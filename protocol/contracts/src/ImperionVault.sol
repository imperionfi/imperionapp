// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ImperionAuth} from "./governance/ImperionAuth.sol";
import {RatePools} from "./RatePools.sol";

/// @title ImperionVault
/// @notice A liquidity vault (ERC-4626, USDG in, shares out). It spreads its USDG over rate pools by target weights and
///         earns what they earn: the upfront fee of every swap, cap premiums, and the pools' side of every swap's
///         result (which can be a loss). Its share price is the value of what it holds, so earnings show as a rising
///         price.
///
///         In each pool the vault's liquidity sits in a band around Morpho's time-averaged rate that moves with that
///         rate every block, so it is always placed around the current rate without anyone moving it. `rebalance`
///         (anyone may call it; the keeper does) brings the split back to the targets and keeps a share idle for
///         withdrawals.
///
///         Withdrawals are paid from idle USDG first, then from pools as far as each pool's liquidity is free (what the
///         pool's open swaps and caps do not need). `maxWithdraw` says how much that is right now. The timelock sets
///         the targets; the guardian can pause deposits.
contract ImperionVault is ERC4626, ImperionAuth {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_POOLS = 9;
    uint16 public constant MIN_IDLE_BPS = 200;

    RatePools public immutable pools;
    bytes32[] internal _targets;
    mapping(bytes32 => uint16) public weightBps;
    uint16 public idleBps = 1000;
    bool public depositsPaused;
    uint256 private _locked = 1;

    event TargetsSet(bytes32[] pools, uint16[] weights, uint16 idleBps);
    event Rebalanced(uint256 idle, uint256 total);
    event DepositsPaused(bool paused);

    error BadTargets();
    error Paused();
    error Reentered();
    error NotEnoughFree(uint256 available);

    modifier nonReentrant() {
        if (_locked != 1) revert Reentered();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address owner_, address guardian_, RatePools pools_, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        ERC4626(pools_.usdg())
        ImperionAuth(owner_, guardian_)
    {
        pools = pools_;
        IERC20(asset()).forceApprove(address(pools_), type(uint256).max);
    }

    // ---------- configuration ----------

    /// @notice Pools and their weights in basis points; what is left of 10,000 stays idle, at least `idle`.
    function setTargets(bytes32[] calldata ids, uint16[] calldata weights, uint16 idle) external onlyOwner {
        if (ids.length != weights.length || ids.length > MAX_POOLS || idle < MIN_IDLE_BPS) revert BadTargets();
        uint256 sum = idle;
        for (uint256 i; i < _targets.length; i++) weightBps[_targets[i]] = 0;
        for (uint256 i; i < ids.length; i++) {
            pools.info(ids[i]); // reverts for an unknown pool
            if (weightBps[ids[i]] != 0) revert BadTargets();
            weightBps[ids[i]] = weights[i];
            sum += weights[i];
        }
        if (sum != 10_000) revert BadTargets();
        // pools dropped from the targets keep their liquidity until rebalance can take it out; a pool is counted once
        bytes32[] memory before = _all();
        delete _held;
        for (uint256 i; i < before.length; i++) {
            bytes32 x = before[i];
            bool targeted;
            for (uint256 j; j < ids.length; j++) targeted = targeted || ids[j] == x;
            bool listed;
            for (uint256 j; j < _held.length; j++) listed = listed || _held[j] == x;
            if (!targeted && !listed && pools.sharesOf(x, address(this)) > 0) _held.push(x);
        }
        _targets = ids;
        idleBps = idle;
        emit TargetsSet(ids, weights, idle);
    }

    /// @dev pools no longer in the targets that still hold some of the vault's liquidity
    bytes32[] internal _held;

    function setDepositsPaused(bool paused) external onlyGuardian {
        depositsPaused = paused;
        emit DepositsPaused(paused);
    }

    function targets() external view returns (bytes32[] memory) {
        return _targets;
    }

    // ---------- value ----------

    function _all() internal view returns (bytes32[] memory out) {
        out = new bytes32[](_targets.length + _held.length);
        for (uint256 i; i < _targets.length; i++) out[i] = _targets[i];
        for (uint256 i; i < _held.length; i++) out[_targets.length + i] = _held[i];
    }

    /// @notice Idle USDG plus the value of the vault's share of every pool it is in.
    function totalAssets() public view override returns (uint256 t) {
        t = IERC20(asset()).balanceOf(address(this));
        bytes32[] memory ids = _all();
        for (uint256 i; i < ids.length; i++) {
            uint256 s = pools.sharesOf(ids[i], address(this));
            if (s > 0) t += pools.assetsOf(ids[i], s);
        }
    }

    /// @notice What could leave right now: idle USDG plus the free part of each pool position.
    function available() public view returns (uint256 a) {
        a = IERC20(asset()).balanceOf(address(this));
        bytes32[] memory ids = _all();
        for (uint256 i; i < ids.length; i++) {
            uint256 s = pools.sharesOf(ids[i], address(this));
            if (s == 0) continue;
            uint256 mine = pools.assetsOf(ids[i], s);
            uint256 f = pools.free(ids[i]);
            a += mine < f ? mine : f;
        }
    }

    function maxDeposit(address) public view override returns (uint256) {
        return depositsPaused ? 0 : type(uint256).max;
    }

    function maxMint(address) public view override returns (uint256) {
        return depositsPaused ? 0 : type(uint256).max;
    }

    function maxWithdraw(address owner_) public view override returns (uint256) {
        uint256 own = _convertToAssets(balanceOf(owner_), Math.Rounding.Floor);
        uint256 a = available();
        return own < a ? own : a;
    }

    function maxRedeem(address owner_) public view override returns (uint256) {
        uint256 own = balanceOf(owner_);
        uint256 a = _convertToShares(available(), Math.Rounding.Floor);
        return own < a ? own : a;
    }

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    // ---------- moving liquidity ----------

    function deposit(uint256 assets, address receiver) public override nonReentrant returns (uint256) {
        if (depositsPaused) revert Paused();
        return super.deposit(assets, receiver);
    }

    function mint(uint256 shares, address receiver) public override nonReentrant returns (uint256) {
        if (depositsPaused) revert Paused();
        return super.mint(shares, receiver);
    }

    function withdraw(uint256 assets, address receiver, address owner_) public override nonReentrant returns (uint256) {
        return super.withdraw(assets, receiver, owner_);
    }

    function redeem(uint256 shares, address receiver, address owner_) public override nonReentrant returns (uint256) {
        return super.redeem(shares, receiver, owner_);
    }

    /// @dev Pulls from pools until idle USDG covers `assets`, then pays.
    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares) internal override {
        _pull(assets);
        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    function _pull(uint256 need) internal {
        IERC20 u = IERC20(asset());
        bytes32[] memory ids = _all();
        for (uint256 i; i < ids.length && u.balanceOf(address(this)) < need; i++) {
            uint256 s = pools.sharesOf(ids[i], address(this));
            if (s == 0) continue;
            uint256 short = need - u.balanceOf(address(this));
            uint256 f = pools.free(ids[i]);
            uint256 take = short < f ? short : f;
            uint256 sh = pools.sharesFor(ids[i], take);
            if (sh > s) sh = s;
            if (sh == 0) continue;
            try pools.withdraw(ids[i], sh, address(this)) {} catch {}
        }
        uint256 have = u.balanceOf(address(this));
        if (have < need) revert NotEnoughFree(have);
    }

    /// @notice Brings each pool back to its target weight and keeps `idleBps` idle. Anyone may call it.
    function rebalance() external nonReentrant {
        uint256 total = totalAssets();
        IERC20 u = IERC20(asset());
        bytes32[] memory ids = _all();
        // take out what is over target (pools no longer targeted have a target of zero)
        for (uint256 i; i < ids.length; i++) {
            uint256 s = pools.sharesOf(ids[i], address(this));
            if (s == 0) continue;
            uint256 mine = pools.assetsOf(ids[i], s);
            uint256 want = (total * weightBps[ids[i]]) / 10_000;
            if (mine <= want) continue;
            uint256 f = pools.free(ids[i]);
            uint256 take = mine - want < f ? mine - want : f;
            uint256 sh = pools.sharesFor(ids[i], take);
            if (sh > s) sh = s;
            if (sh > 0) try pools.withdraw(ids[i], sh, address(this)) {} catch {}
        }
        // then fill what is under target out of what is idle above the buffer
        uint256 keep = (total * idleBps) / 10_000;
        for (uint256 i; i < _targets.length; i++) {
            uint256 idle = u.balanceOf(address(this));
            if (idle <= keep) break;
            uint256 s = pools.sharesOf(_targets[i], address(this));
            uint256 mine = s == 0 ? 0 : pools.assetsOf(_targets[i], s);
            uint256 want = (total * weightBps[_targets[i]]) / 10_000;
            if (mine >= want) continue;
            uint256 put = want - mine < idle - keep ? want - mine : idle - keep;
            if (put > 0) pools.deposit(_targets[i], put);
        }
        _dropEmpty();
        emit Rebalanced(u.balanceOf(address(this)), total);
    }

    function _dropEmpty() internal {
        uint256 i;
        while (i < _held.length) {
            if (pools.sharesOf(_held[i], address(this)) == 0) {
                _held[i] = _held[_held.length - 1];
                _held.pop();
            } else {
                i++;
            }
        }
    }
}
