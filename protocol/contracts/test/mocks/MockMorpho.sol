// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {MarketParams, Market, MorphoPosition, IIrm} from "../../src/interfaces/IMorpho.sol";
import {MorphoMath} from "../../src/libraries/MorphoMath.sol";

/// @notice Morpho's market accounting, ported for unit tests: accrual with the rate model, the fee as shares, supply,
///         withdraw, borrow and repay with Morpho's rounding, and the same events. No collateral checks, no
///         liquidations (tests set debt directly). Fork tests use the real contract.
contract MockMorpho {
    using MorphoMath for uint256;

    mapping(bytes32 => Market) internal _market;
    mapping(bytes32 => MarketParams) internal _params;
    mapping(bytes32 => mapping(address => MorphoPosition)) internal _position;
    mapping(address => bool) public isIrmEnabled;

    event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares);

    function enableIrm(address irm) external {
        isIrmEnabled[irm] = true;
    }

    function createMarket(MarketParams memory p) external returns (bytes32 id) {
        id = keccak256(abi.encode(p));
        require(_market[id].lastUpdate == 0, "exists");
        _market[id].lastUpdate = uint128(block.timestamp);
        _params[id] = p;
    }

    function market(bytes32 id) external view returns (Market memory) {
        return _market[id];
    }

    function idToMarketParams(bytes32 id) external view returns (MarketParams memory) {
        return _params[id];
    }

    function position(bytes32 id, address user) external view returns (MorphoPosition memory) {
        return _position[id][user];
    }

    function setFee(bytes32 id, uint256 fee) external {
        _accrue(id);
        _market[id].fee = uint128(fee);
    }

    function accrueInterest(MarketParams memory p) external {
        _accrue(keccak256(abi.encode(p)));
    }

    function _accrue(bytes32 id) internal {
        Market storage m = _market[id];
        uint256 elapsed = block.timestamp - m.lastUpdate;
        if (elapsed == 0) return;
        MarketParams memory p = _params[id];
        uint256 rate = IIrm(p.irm).borrowRateView(p, m);
        uint256 interest = MorphoMath.wMulDown(m.totalBorrowAssets, MorphoMath.wTaylorCompounded(rate, elapsed));
        m.totalBorrowAssets += uint128(interest);
        m.totalSupplyAssets += uint128(interest);
        uint256 feeShares;
        if (m.fee != 0) {
            uint256 feeAmount = MorphoMath.wMulDown(interest, m.fee);
            feeShares = MorphoMath.toSharesDown(feeAmount, m.totalSupplyAssets - feeAmount, m.totalSupplyShares);
            m.totalSupplyShares += uint128(feeShares);
        }
        emit AccrueInterest(id, rate, interest, feeShares);
        m.lastUpdate = uint128(block.timestamp);
    }

    function supply(MarketParams memory p, uint256 assets, uint256 shares, address onBehalf, bytes memory)
        external
        returns (uint256, uint256)
    {
        bytes32 id = keccak256(abi.encode(p));
        _accrue(id);
        Market storage m = _market[id];
        if (assets > 0) shares = MorphoMath.toSharesDown(assets, m.totalSupplyAssets, m.totalSupplyShares);
        else assets = Math.mulDiv(shares, m.totalSupplyAssets + 1, m.totalSupplyShares + 1e6, Math.Rounding.Ceil);
        _position[id][onBehalf].supplyShares += shares;
        m.totalSupplyShares += uint128(shares);
        m.totalSupplyAssets += uint128(assets);
        IERC20(p.loanToken).transferFrom(msg.sender, address(this), assets);
        return (assets, shares);
    }

    function withdraw(MarketParams memory p, uint256 assets, uint256 shares, address onBehalf, address receiver)
        external
        returns (uint256, uint256)
    {
        bytes32 id = keccak256(abi.encode(p));
        require(msg.sender == onBehalf, "unauthorized");
        _accrue(id);
        Market storage m = _market[id];
        if (assets > 0) shares = Math.mulDiv(assets, m.totalSupplyShares + 1e6, m.totalSupplyAssets + 1, Math.Rounding.Ceil);
        else assets = MorphoMath.toAssetsDown(shares, m.totalSupplyAssets, m.totalSupplyShares);
        _position[id][onBehalf].supplyShares -= shares;
        m.totalSupplyShares -= uint128(shares);
        m.totalSupplyAssets -= uint128(assets);
        require(m.totalBorrowAssets <= m.totalSupplyAssets, "insufficient liquidity");
        IERC20(p.loanToken).transfer(receiver, assets);
        return (assets, shares);
    }

    /// @notice Test helper: `onBehalf` borrows `assets` (no collateral check), USDG sent to `receiver`.
    function borrow(MarketParams memory p, uint256 assets, address onBehalf, address receiver) external returns (uint256 shares) {
        bytes32 id = keccak256(abi.encode(p));
        _accrue(id);
        Market storage m = _market[id];
        shares = Math.mulDiv(assets, m.totalBorrowShares + 1e6, m.totalBorrowAssets + 1, Math.Rounding.Ceil);
        _position[id][onBehalf].borrowShares += uint128(shares);
        m.totalBorrowShares += uint128(shares);
        m.totalBorrowAssets += uint128(assets);
        require(m.totalBorrowAssets <= m.totalSupplyAssets, "insufficient liquidity");
        IERC20(p.loanToken).transfer(receiver, assets);
    }

    /// @notice Test helper: repays `shares` of `onBehalf`'s debt, paid by the caller.
    function repay(MarketParams memory p, uint256 shares, address onBehalf) external returns (uint256 assets) {
        bytes32 id = keccak256(abi.encode(p));
        _accrue(id);
        Market storage m = _market[id];
        assets = Math.mulDiv(shares, m.totalBorrowAssets + 1, m.totalBorrowShares + 1e6, Math.Rounding.Ceil);
        _position[id][onBehalf].borrowShares -= uint128(shares);
        m.totalBorrowShares -= uint128(shares);
        m.totalBorrowAssets = assets > m.totalBorrowAssets ? 0 : m.totalBorrowAssets - uint128(assets);
        IERC20(p.loanToken).transferFrom(msg.sender, address(this), assets);
    }

    /// @notice Test helper: a loss on the supply side (bad debt written off).
    function writeOff(bytes32 id, uint256 assets) external {
        _accrue(id);
        _market[id].totalSupplyAssets -= uint128(assets);
        _market[id].totalBorrowAssets -= uint128(assets);
    }
}

/// @notice A rate model with a settable rate per second, or one that reverts.
contract MockIrm is IIrm {
    uint256 public rate;
    bool public broken;

    function setRate(uint256 r) external {
        rate = r;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function borrowRateView(MarketParams memory, Market memory) external view returns (uint256) {
        require(!broken, "irm down");
        return rate;
    }
}

/// @notice A Morpho collateral oracle that answers a settable price, or reverts.
contract MockMorphoOracle {
    uint256 public p = 1e36;
    bool public broken;

    function set(uint256 v, bool b) external {
        p = v;
        broken = b;
    }

    function price() external view returns (uint256) {
        require(!broken, "oracle down");
        return p;
    }
}

contract MockToken is ERC20 {
    uint8 internal immutable _dec;

    constructor(string memory n, uint8 d) ERC20(n, n) {
        _dec = d;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}

/// @notice A Chainlink feed with a settable answer and update time.
contract MockFeed {
    uint8 public decimals;
    int256 public answer;
    uint256 public updatedAt;
    bool public broken;
    string public description;

    constructor(uint8 d, int256 a, string memory desc) {
        decimals = d;
        answer = a;
        updatedAt = block.timestamp;
        description = desc;
    }

    function set(int256 a, uint256 at) external {
        answer = a;
        updatedAt = at;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        require(!broken, "feed down");
        return (1, answer, updatedAt, updatedAt, 1);
    }
}
