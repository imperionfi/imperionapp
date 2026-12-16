// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {Currency, CurrencyLibrary} from "v4-core/types/Currency.sol";
import {BalanceDelta} from "v4-core/types/BalanceDelta.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {ILaunchCurve, ILaunchFactory, IBurnable} from "./ILaunch.sol";

interface ISplitterView {
    function burnPot() external view returns (address);
}

/// @title ImperionBurnPot
/// @notice Holds the burn part of the Imperion token's tax. Its ETH can do exactly one thing: buy the Imperion token and
///         burn it with the token's own burn(), so the total supply falls by what was burned (checked on every burn;
///         nothing is ever sent to a dead address). Imperion tokens that arrive here are burned with the next burn.
///         - setToken: the setter wallet, once, after the launch. Every launch setting is read back from the factory
///           and must be exactly right: launched by the expected dev wallet, tax paid to the splitter, 3% tax, paired
///           with ETH, buyback off. Any other token is refused.
///         - burn: anyone may call it, at most once every 30 minutes. One burn spends at most 1% of the market's ETH
///           depth; what the cap leaves waits for the next. Below 0.001 ETH it waits too, but never longer than 24
///           hours after the last burn that spent ETH.
///         - it buys on the launch curve while the token trades there, and in the token's v4 pool afterwards.
///         No owner, no withdrawal. If the launch is ever rescued there is nowhere to buy and the ETH stays here.
/// @dev Anyone may burn because a forced buy is only worth attacking when it is large against the market: here it is
///      capped at 1% of depth, and in the pool also by a hard price limit of a 1% move of the sqrt price. Buying
///      ahead of a burn and selling after it costs a trader the token's own 3% tax twice, far more than the burn moves.
contract ImperionBurnPot is IUnlockCallback {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 public constant BPS = 10_000;
    uint256 public constant DEPTH_BPS = 100;
    uint256 public constant MIN_INTERVAL = 30 minutes;
    uint256 public constant MAX_WAIT = 24 hours;
    uint256 public constant MIN_BURN = 0.001 ether;
    uint16 public constant TAX_BPS = 300;
    uint256 internal constant Q96 = 2 ** 96;

    address public immutable setter;
    address public immutable expectedDeployer;
    address public immutable splitter;
    ILaunchFactory public immutable factory;
    IPoolManager public immutable poolManager;
    address public immutable launchHook;

    IBurnable public token;
    uint256 public startedAt;
    uint256 public lastBurnAt;
    uint256 public lastEthBurnAt;
    uint256 public burnCount;
    uint256 public totalEthSpent;
    uint256 public totalBurned;

    uint256 private _locked = 1;

    struct Market {
        bool open;
        bool onCurve;
        address curve;
        uint24 fee;
        int24 tickSpacing;
        uint160 priceLimit;
        uint256 cap;
    }

    event TokenSet(address indexed token);
    event Burned(uint256 indexed n, address indexed caller, uint256 ethSpent, uint256 tokensBurned, bool onCurve);

    error NotSetter();
    error AlreadySet();
    error NotSet();
    error ZeroAddress();
    error SplitterNotWired();
    error NotALaunch();
    error WrongDeployer(address deployer);
    error WrongRecipient(address recipient);
    error NotEthPaired();
    error WrongTax(uint16 bps);
    error BuybackOn();
    error TooSoon(uint256 at);
    error TooSmall(uint256 amount);
    error NothingToBurn();
    error NoMarket();
    error NotPoolManager();
    error Slippage();
    error Overspent();
    error SupplyDidNotFall();
    error Reentered();

    modifier nonReentrant() {
        if (_locked != 1) revert Reentered();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address setter_, ILaunchFactory factory_, address splitter_, address expectedDeployer_) {
        if (setter_ == address(0) || address(factory_) == address(0) || splitter_ == address(0) || expectedDeployer_ == address(0)) {
            revert ZeroAddress();
        }
        setter = setter_;
        factory = factory_;
        splitter = splitter_;
        expectedDeployer = expectedDeployer_;
        poolManager = IPoolManager(factory_.poolManager());
        launchHook = factory_.memeHook();
    }

    receive() external payable {}

    function setToken(address t) external nonReentrant {
        if (msg.sender != setter) revert NotSetter();
        if (address(token) != address(0)) revert AlreadySet();
        if (t == address(0)) revert ZeroAddress();
        if (ISplitterView(splitter).burnPot() != address(this)) revert SplitterNotWired();
        ILaunchFactory.Launch memory l = factory.getLaunchedToken(t);
        if (!l.exists || l.token != t) revert NotALaunch();
        if (l.deployer != expectedDeployer) revert WrongDeployer(l.deployer);
        if (l.creatorFeeRecipient != splitter) revert WrongRecipient(l.creatorFeeRecipient);
        if (l.pairToken != address(0)) revert NotEthPaired();
        if (l.creatorTaxBps != TAX_BPS) revert WrongTax(l.creatorTaxBps);
        if (l.buybackEnabled) revert BuybackOn();
        token = IBurnable(t);
        startedAt = block.timestamp;
        emit TokenSet(t);
    }

    // ---------- views ----------

    function market() external view returns (bool open, bool onCurve, uint256 cap) {
        if (address(token) == address(0)) return (false, false, type(uint256).max);
        Market memory m = _market();
        return (m.open, m.onCurve, m.cap);
    }

    /// @notice What burn() would do: the ETH it would spend, the earliest time it may run, whether it would run now,
    ///         and the Imperion tokens here that it would burn.
    function preview() external view returns (uint256 amount, uint256 nextAt, bool ready, uint256 tokens) {
        if (address(token) == address(0)) return (0, 0, false, 0);
        Market memory m = _market();
        tokens = token.balanceOf(address(this));
        uint256 since = _since();
        uint256 open = since + MIN_INTERVAL;
        if (open < block.timestamp) open = block.timestamp;
        amount = _capped(m.open ? m.cap : type(uint256).max);
        if (amount > 0) {
            nextAt = open;
            if (amount < MIN_BURN && _sinceEth() + MAX_WAIT > nextAt) nextAt = _sinceEth() + MAX_WAIT;
        }
        if (tokens > 0 && (nextAt == 0 || open < nextAt)) nextAt = open;
        if (block.timestamp >= since + MIN_INTERVAL) {
            (uint256 spend,) = _plan(m);
            ready = tokens > 0 || spend > 0;
        }
    }

    // ---------- the burn ----------

    function burn(uint256 minTokensOut) external nonReentrant returns (uint256 ethSpent, uint256 burned) {
        if (address(token) == address(0)) revert NotSet();
        uint256 since = _since();
        if (block.timestamp < since + MIN_INTERVAL) revert TooSoon(since + MIN_INTERVAL);
        Market memory m = _market();
        uint256 balBefore = address(this).balance;
        uint256 heldBefore = token.balanceOf(address(this));
        (uint256 spend, uint256 capped) = _plan(m);
        if (spend == 0 && heldBefore == 0) {
            if (balBefore == 0) revert NothingToBurn();
            if (!m.open) revert NoMarket();
            revert TooSmall(capped);
        }
        lastBurnAt = block.timestamp;
        if (spend > 0) {
            lastEthBurnAt = block.timestamp;
            if (m.onCurve) ILaunchCurve(m.curve).buy{value: spend}(spend, 0, address(this));
            else poolManager.unlock(abi.encode(spend, m.fee, m.tickSpacing, m.priceLimit));
            ethSpent = balBefore - address(this).balance;
            if (ethSpent > spend) revert Overspent();
            uint256 got = token.balanceOf(address(this)) - heldBefore;
            // a partly filled buy is held to the same price floor
            if (ethSpent == spend ? got < minTokensOut : (minTokensOut * ethSpent) / spend > got) revert Slippage();
        }
        burned = token.balanceOf(address(this));
        burnCount += 1;
        totalEthSpent += ethSpent;
        totalBurned += burned;
        uint256 supplyBefore = token.totalSupply();
        token.burn(burned);
        if (supplyBefore - token.totalSupply() != burned) revert SupplyDidNotFall();
        emit Burned(burnCount, msg.sender, ethSpent, burned, spend > 0 && m.onCurve);
    }

    // ---------- internals ----------

    function _since() internal view returns (uint256) {
        return lastBurnAt == 0 ? startedAt : lastBurnAt;
    }

    function _sinceEth() internal view returns (uint256) {
        return lastEthBurnAt == 0 ? startedAt : lastEthBurnAt;
    }

    function _capped(uint256 cap) internal view returns (uint256) {
        uint256 b = address(this).balance;
        return b < cap ? b : cap;
    }

    /// @dev The ETH a burn now would spend, and the capped amount before the small-amount rule.
    function _plan(Market memory m) internal view returns (uint256 spend, uint256 capped) {
        if (!m.open) return (0, 0);
        capped = _capped(m.cap);
        spend = capped < MIN_BURN && block.timestamp < _sinceEth() + MAX_WAIT ? 0 : capped;
    }

    function _key(uint24 fee, int24 spacing) internal view returns (PoolKey memory) {
        return PoolKey(CurrencyLibrary.ADDRESS_ZERO, Currency.wrap(address(token)), fee, spacing, IHooks(launchHook));
    }

    /// @dev Curve: 1% of its quote reserve (virtual included). Pool: 1% of the in-range ETH depth L / sqrtP, and a
    ///      price limit of a 1% move of the sqrt price, so even liquidity added just before cannot make a burn move
    ///      the price further.
    function _market() internal view returns (Market memory m) {
        m.cap = type(uint256).max;
        ILaunchFactory.Launch memory l = factory.getLaunchedToken(address(token));
        if (l.phase == ILaunchFactory.Phase.Curve) {
            m.onCurve = true;
            m.curve = l.curve;
            if (ILaunchCurve(l.curve).readyToGraduate()) return m;
            (uint256 q,) = ILaunchCurve(l.curve).getReserves();
            m.cap = (q * DEPTH_BPS) / BPS;
            m.open = true;
        } else if (l.phase == ILaunchFactory.Phase.PoolCreated) {
            m.fee = l.poolFee;
            m.tickSpacing = l.tickSpacing;
            PoolId id = _key(l.poolFee, l.tickSpacing).toId();
            (uint160 sqrtP,,,) = poolManager.getSlot0(id);
            if (sqrtP == 0) return m;
            uint128 liq = poolManager.getLiquidity(id);
            m.cap = ((uint256(liq) * Q96) / sqrtP * DEPTH_BPS) / BPS;
            uint256 limit = (uint256(sqrtP) * BPS) / (BPS + DEPTH_BPS);
            m.priceLimit = limit > TickMath.MIN_SQRT_PRICE ? uint160(limit) : TickMath.MIN_SQRT_PRICE + 1;
            m.open = true;
        }
    }

    /// @dev ETH is currency0 in the launch pool, so the buy is zeroForOne.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (uint256 ethIn, uint24 fee, int24 spacing, uint160 limit) = abi.decode(data, (uint256, uint24, int24, uint160));
        BalanceDelta d = poolManager.swap(_key(fee, spacing), SwapParams({zeroForOne: true, amountSpecified: -int256(ethIn), sqrtPriceLimitX96: limit}), "");
        int128 a0 = d.amount0();
        int128 a1 = d.amount1();
        if (a0 >= 0 || a1 <= 0) revert Slippage();
        uint256 owe = uint256(uint128(-a0));
        if (owe > ethIn) revert Overspent();
        poolManager.settle{value: owe}();
        poolManager.take(Currency.wrap(address(token)), address(this), uint256(uint128(a1)));
        return "";
    }
}
