// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ImperionAuth} from "./governance/ImperionAuth.sol";
import {ImperionPositions} from "./ImperionPositions.sol";
import {RateOracle} from "./RateOracle.sol";
import {RatePools} from "./RatePools.sol";
import {MarginAssets} from "./MarginAssets.sol";
import {SwapMath} from "./libraries/SwapMath.sol";
import {SwapsExt} from "./libraries/SwapsExt.sol";
import {IMorpho} from "./interfaces/IMorpho.sol";

/// @title ImperionSwaps
/// @notice Fixed-for-floating swaps on Morpho's real USDG rates, each one a transferable token (ERC-721, `positions`).
///
///         A swap has a pool (a Morpho market, the borrow or supply rate, a term), a notional in USDG, a direction
///         (pay the fixed rate and receive Morpho's rate, or the reverse), the fixed rate agreed at opening and the
///         Morpho index then. Its result accrues every block with no keeper and no payments in between:
///             floating leg = notional * (index now / index at open - 1)
///             fixed leg    = notional * fixed rate * time / 365 days
///         Both legs run until the swap is settled; settlement opens at maturity and anyone may call it.
///
///         Margin is USDG, plus listed stock tokens valued on Chainlink with a haircut. A swap needs initial margin to
///         open and must keep maintenance margin, both a band of rate move over the time left plus a floor, measured
///         against its equity at the market (margin, result so far, the time left at the unwind rate). Below
///         maintenance anyone may start a liquidation auction: over `auctionDuration` the discount at which a
///         liquidator buys the stock margin and the bonus it earns grow from zero to their maximum, so liquidations
///         happen at the smallest discount someone accepts. Every swap also has a loss limit: once its loss at market
///         reaches it, anyone may close it.
///
///         A lock (a payer on the borrow rate) may be linked to its owner's Morpho loan; a roll then sizes the new swap
///         to the loan as it is. An earn position (a receiver on the supply rate) holds its margin as a Morpho deposit
///         in the same market, so the deposit's floating interest pays the floating leg and what is left is the
///         fixed rate, exactly.
///
///         Proceeds of anything a third party triggers (settle, stop, liquidate) are credited and claimed with
///         `claim`, so a wallet that cannot receive never blocks anyone.
contract ImperionSwaps is ImperionAuth, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;
    uint256 public constant MAX_TOKENS = 3;
    uint256 public constant SETTLE_GRACE = 1 days;

    uint8 public constant END_CLOSE = 0;
    uint8 public constant END_SETTLE = 1;
    uint8 public constant END_STOP = 2;
    uint8 public constant END_LIQUIDATE = 3;

    struct Position {
        bytes32 pool;
        bytes32 market;
        uint8 side;
        uint32 term;
        bool payFixed;
        bool autoRoll;
        bool earn;
        uint40 openedAt;
        uint40 maturity;
        uint40 auctionAt;
        address loanOwner;
        uint128 notional;
        uint128 rate;
        uint256 openIndex;
        uint256 margin;
        uint256 earnShares;
        uint128 lossLimit;
        uint128 rollLimit;
    }

    struct OpenParams {
        bytes32 pool;
        bool payFixed;
        uint256 notional;
        uint256 margin;
        /// worst fixed rate accepted: the most a payer pays, the least a receiver receives
        uint256 limitRate;
        /// close at market once the loss reaches this (0: the margin posted)
        uint256 lossLimit;
        bool autoRoll;
        /// roll only at a rate no worse than this (0: any rate)
        uint256 rollLimit;
        /// link a lock to the recipient's Morpho loan (payers on the borrow rate only)
        bool linkLoan;
        address recipient;
        uint256 deadline;
    }

    struct EarnParams {
        bytes32 pool;
        uint256 amount;
        uint256 minRate;
        bool autoRoll;
        uint256 rollLimit;
        address recipient;
        uint256 deadline;
    }

    IERC20 public immutable usdg;
    RateOracle public immutable oracle;
    RatePools public immutable pools;
    MarginAssets public immutable assets;
    IMorpho public immutable morpho;
    ImperionPositions public immutable positions;

    // margin and liquidation rules, inside bounds fixed here
    uint64 public imBand = 0.1e18;
    uint64 public mmBand = 0.06e18;
    uint64 public imFloor = 0.002e18;
    uint64 public mmFloor = 0.001e18;
    uint32 public auctionDuration = 1 hours;
    uint16 public discountMaxBps = 500;
    uint16 public bonusMaxBps = 50;
    uint128 public stopTip = 1e6;
    uint128 public minNotional = 100e6;

    uint256 public nextId = 1;
    mapping(uint256 id => Position) internal _positions;
    mapping(uint256 id => address[]) internal _tokens;
    mapping(uint256 id => mapping(address token => uint256)) public collateral;
    mapping(address account => uint256) public owed;
    mapping(address account => mapping(address token => uint256)) public owedToken;

    event Opened(uint256 indexed id, address indexed owner, bytes32 indexed pool, bool payFixed, bool earn, uint256 notional, uint256 rate, uint256 fee, uint256 margin, uint256 index);
    event MarginChanged(uint256 indexed id, address indexed token, int256 delta, uint256 held);
    event SettingsChanged(uint256 indexed id, bool autoRoll, uint256 rollLimit, uint256 lossLimit);
    event Ended(uint256 indexed id, uint8 indexed how, int256 result, int256 remaining, uint256 fee, uint256 payout, uint256 shortfall);
    event Rolled(uint256 indexed oldId, uint256 indexed newId);
    event AuctionStarted(uint256 indexed id, int256 equity, uint256 maintenance);
    event AuctionCancelled(uint256 indexed id);
    event Liquidated(uint256 indexed id, address indexed liquidator, uint256 bonus, uint256 paidForTokens);
    event Claimed(address indexed account, address indexed token, address to, uint256 amount);
    event RulesSet();

    error NotOwnerOf(uint256 id);
    error Expired();
    error TooSmall();
    error RateLimit(uint256 rate);
    error BelowInitialMargin(int256 equity, uint256 required);
    error NoLoan(uint256 debt);
    error NotBorrowPayer();
    error NotEarnPool();
    error InAuction();
    error NotInAuction();
    error Healthy();
    error NotMatured();
    error Matured();
    error NeedsLiquidation(uint256 shortfall);
    error TooManyTokens();
    error TokenNotAccepted(address token);
    error LossLimitNotReached(int256 loss);
    error Slippage(uint256 pay);
    error BadParams();
    error Nothing();

    constructor(address owner_, address guardian_, IERC20 usdg_, RateOracle oracle_, RatePools pools_, MarginAssets assets_)
        ImperionAuth(owner_, guardian_)
    {
        positions = new ImperionPositions("Imperion Swap", "IMPRN-SWAP");
        usdg = usdg_;
        oracle = oracle_;
        pools = pools_;
        assets = assets_;
        morpho = oracle_.morpho();
        if (address(pools_.usdg()) != address(usdg_) || address(pools_.oracle()) != address(oracle_)) revert BadParams();
        usdg_.forceApprove(address(morpho), type(uint256).max);
    }

    // ---------- rules (the timelock) ----------

    struct Rules {
        uint64 imBand;
        uint64 mmBand;
        uint64 imFloor;
        uint64 mmFloor;
        uint32 auctionDuration;
        uint16 discountMaxBps;
        uint16 bonusMaxBps;
        uint128 stopTip;
        uint128 minNotional;
    }

    /// @notice Margin, liquidation and stop rules. Bounds: initial band 2% to 100% a year, maintenance band above zero
    ///         and at most the initial one, floors up to 5% (maintenance at most initial), auctions 10 minutes to a
    ///         day, discount up to 10%, bonus up to 1%, stop tip up to 5 USDG, minimum notional up to 10,000 USDG.
    function setRules(Rules calldata r) external onlyOwner {
        if (
            r.imBand < 0.02e18 || r.imBand > 1e18 || r.mmBand == 0 || r.mmBand > r.imBand || r.imFloor > 0.05e18
                || r.mmFloor > r.imFloor || r.auctionDuration < 10 minutes || r.auctionDuration > 1 days
                || r.discountMaxBps > 1000 || r.bonusMaxBps > 100 || r.stopTip > 5e6 || r.minNotional > 10_000e6
        ) revert BadParams();
        (imBand, mmBand, imFloor, mmFloor) = (r.imBand, r.mmBand, r.imFloor, r.mmFloor);
        (auctionDuration, discountMaxBps, bonusMaxBps, stopTip, minNotional) =
            (r.auctionDuration, r.discountMaxBps, r.bonusMaxBps, r.stopTip, r.minNotional);
        emit RulesSet();
    }

    // ---------- opening ----------

    function open(OpenParams calldata o) external nonReentrant returns (uint256 id) {
        if (block.timestamp > o.deadline) revert Expired();
        (uint256 rate, uint256 fee) = pools.quote(o.pool, o.payFixed, o.notional);
        if (o.payFixed ? rate > o.limitRate : rate < o.limitRate) revert RateLimit(rate);
        usdg.safeTransferFrom(msg.sender, address(this), o.margin + fee);
        Position memory p = _new(o.pool, o.payFixed, o.notional, rate, o.margin);
        p.autoRoll = o.autoRoll;
        p.rollLimit = uint128(o.rollLimit);
        p.lossLimit = uint128(o.lossLimit == 0 ? o.margin : o.lossLimit);
        if (o.linkLoan) {
            if (p.side != 0 || !o.payFixed) revert NotBorrowPayer();
            uint256 debt = oracle.debtOf(p.market, o.recipient);
            if (debt < o.notional) revert NoLoan(debt);
            p.loanOwner = o.recipient;
        }
        uint256 im = initialMargin(o.notional, p.term);
        if (o.margin < im) revert BelowInitialMargin(int256(o.margin), im);
        id = _start(p, o.recipient, fee);
    }

    /// @notice Earn a fixed rate: `amount` USDG, less the pool's fee, goes into Morpho's market as a deposit held for
    ///         this position, and the position receives the fixed rate on it against the supply rate. At the end it
    ///         holds the deposit plus exactly the fixed interest.
    function openEarn(EarnParams calldata e) external nonReentrant returns (uint256 id) {
        if (block.timestamp > e.deadline) revert Expired();
        usdg.safeTransferFrom(msg.sender, address(this), e.amount);
        id = _openEarn(e.pool, e.amount, e.minRate, e.autoRoll, e.rollLimit, e.recipient);
    }

    function _openEarn(bytes32 pool, uint256 amount, uint256 minRate, bool autoRoll, uint256 rollLimit, address to)
        internal
        returns (uint256 id)
    {
        (, uint8 side, uint32 term,) = pools.info(pool);
        if (side != 1) revert NotEarnPool();
        uint256 fee = pools.feeFor(pool, amount, term);
        if (amount <= fee) revert TooSmall();
        uint256 n = amount - fee;
        (uint256 rate, uint256 f2) = pools.quote(pool, false, n);
        fee = f2; // the fee on what is deposited, never more than the first estimate
        n = amount - fee;
        if (rate < minRate) revert RateLimit(rate);
        Position memory p = _new(pool, false, n, rate, 0);
        p.earn = true;
        p.autoRoll = autoRoll;
        p.rollLimit = uint128(rollLimit);
        (, p.earnShares) = morpho.supply(oracle.params(p.market), n, 0, address(this), "");
        p.lossLimit = uint128(n);
        id = _start(p, to, fee);
    }

    function _new(bytes32 pool, bool payFixed, uint256 notional, uint256 rate, uint256 margin)
        internal
        view
        returns (Position memory p)
    {
        if (notional < minNotional) revert TooSmall();
        (bytes32 market, uint8 side, uint32 term,) = pools.info(pool);
        p.pool = pool;
        p.market = market;
        p.side = side;
        p.term = term;
        p.payFixed = payFixed;
        p.openedAt = uint40(block.timestamp);
        p.maturity = uint40(block.timestamp + term);
        p.notional = uint128(notional);
        p.rate = uint128(rate);
        p.openIndex = oracle.index(market, side);
        p.margin = margin;
    }

    function _start(Position memory p, address to, uint256 fee) internal returns (uint256 id) {
        oracle.poke(p.market);
        pools.book(p.pool, p.payFixed, p.notional, p.rate, p.openIndex, p.openedAt);
        if (fee > 0) {
            usdg.safeTransfer(address(pools), fee);
            pools.collect(p.pool, fee, fee);
        }
        id = nextId++;
        _positions[id] = p;
        positions.mint(to, id);
        emit Opened(id, to, p.pool, p.payFixed, p.earn, p.notional, p.rate, fee, p.margin, p.openIndex);
    }

    // ---------- margin ----------

    /// @notice Adds margin: USDG (`token` = USDG) or a listed stock token. Anyone may add to any swap. A swap in
    ///         auction that is healthy again leaves the auction.
    function addMargin(uint256 id, address token, uint256 amount) external nonReentrant {
        Position storage p = _live(id);
        uint256 held;
        if (token == address(usdg)) {
            held = p.margin += amount;
        } else {
            if (!assets.accepts(token)) revert TokenNotAccepted(token);
            if (collateral[id][token] == 0) {
                if (_tokens[id].length >= MAX_TOKENS) revert TooManyTokens();
                _tokens[id].push(token);
            }
            held = collateral[id][token] += amount;
        }
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        emit MarginChanged(id, token, int256(amount), held);
        _maybeCancel(id, p);
    }

    /// @notice The owner takes margin out, USDG or a stock token, while the swap keeps its initial margin for the time
    ///         left. Not during an auction.
    function withdrawMargin(uint256 id, address token, uint256 amount, address to) external nonReentrant {
        Position storage p = _owned(id);
        if (p.auctionAt != 0) revert InAuction();
        uint256 held;
        if (token == address(usdg)) {
            held = p.margin -= amount;
        } else {
            held = collateral[id][token] -= amount;
            if (held == 0) _dropToken(id, token);
        }
        uint256 left = p.maturity > block.timestamp ? p.maturity - block.timestamp : 0;
        uint256 im = initialMargin(p.notional, left);
        int256 eq = equity(id);
        if (eq < int256(im)) revert BelowInitialMargin(eq, im);
        IERC20(token).safeTransfer(to, amount);
        emit MarginChanged(id, token, -int256(amount), held);
    }

    function setSettings(uint256 id, bool autoRoll, uint256 rollLimit, uint256 lossLimit) external {
        Position storage p = _owned(id);
        if (lossLimit == 0) revert BadParams();
        p.autoRoll = autoRoll;
        p.rollLimit = uint128(rollLimit);
        p.lossLimit = uint128(lossLimit);
        emit SettingsChanged(id, autoRoll, rollLimit, lossLimit);
    }

    // ---------- views ----------

    function ownerOf(uint256 id) external view returns (address) {
        return positions.holderOf(id);
    }

    function position(uint256 id) external view returns (Position memory) {
        return _positions[id];
    }

    function tokensOf(uint256 id) external view returns (address[] memory) {
        return _tokens[id];
    }

    /// @notice The swap's result so far (both legs to this second), signed for its owner.
    function result(uint256 id) public view returns (int256) {
        Position storage p = _positions[id];
        uint256 i = oracle.index(p.market, p.side);
        return SwapMath.pnl(p.payFixed, p.notional, p.rate, p.openIndex, i, block.timestamp - p.openedAt);
    }

    /// @notice USDG margin, the Morpho deposit of an earn position, and stock margin after haircuts.
    function marginValue(uint256 id) public view returns (uint256 v) {
        Position storage p = _positions[id];
        v = p.margin + _earnAssets(p) + (_tokens[id].length == 0 ? 0 : SwapsExt.tokensValue(_tokens, collateral, id, assets));
    }

    /// @notice What the swap is worth to its owner if it closed now at the market: margin, the result so far, the
    ///         value of the time left at the unwind rate, less the fee for it. Health and withdrawals are measured on
    ///         this, so a rate that moves shows in the margin at once, through the time-averaged rate.
    function equity(uint256 id) public view returns (int256) {
        (int256 res, int256 rem, uint256 fee,) = closeValue(id);
        return int256(marginValue(id)) + res + rem - int256(fee);
    }

    /// @notice A band of rate move over the time left, plus a floor; the floor alone once the term is over.
    function maintenance(uint256 id) public view returns (uint256) {
        Position storage p = _positions[id];
        uint256 left = p.maturity > block.timestamp ? p.maturity - block.timestamp : 0;
        return _req(p.notional, mmBand, mmFloor, left);
    }

    function initialMargin(uint256 notional, uint256 duration) public view returns (uint256) {
        return _req(notional, imBand, imFloor, duration);
    }

    function healthy(uint256 id) public view returns (bool) {
        return equity(id) >= int256(maintenance(id));
    }

    /// @notice What closing now at the market would realize: the result, the value of the time left at the unwind
    ///         rate, and the fee for it.
    function closeValue(uint256 id) public view returns (int256 res, int256 remaining, uint256 fee, uint256 unwindRate) {
        Position storage p = _positions[id];
        res = result(id);
        if (p.maturity > block.timestamp) {
            uint256 left = p.maturity - block.timestamp;
            (unwindRate, fee) = pools.unwindQuote(p.pool, p.payFixed, p.notional, left);
            remaining = SwapMath.remainingValue(p.payFixed, p.notional, p.rate, unwindRate, left);
        }
    }

    function _req(uint256 notional, uint256 band, uint256 floor, uint256 duration) internal pure returns (uint256) {
        return Math.mulDiv(notional, band * duration, WAD * YEAR, Math.Rounding.Ceil) + Math.mulDiv(notional, floor, WAD, Math.Rounding.Ceil);
    }

    function _earnAssets(Position storage p) internal view returns (uint256) {
        return p.earnShares == 0 ? 0 : oracle.depositOf(p.market, p.earnShares);
    }

    // ---------- ending a swap ----------

    /// @notice The owner closes before maturity at the market (or settles after it). `limitRate` is the worst unwind
    ///         rate accepted: a payer gets more when it is high, a receiver when it is low.
    function close(uint256 id, uint256 limitRate, address to) external nonReentrant returns (uint256 payout) {
        Position storage p = _owned(id);
        (int256 res, int256 rem, uint256 fee, uint256 ur) = closeValue(id);
        if (p.maturity > block.timestamp && (p.payFixed ? ur < limitRate : ur > limitRate)) revert RateLimit(ur);
        uint256 short;
        (payout, short) = _realize(id, p, res + rem, fee);
        if (short > 0) revert NeedsLiquidation(short);
        _returnTokens(id, to, false);
        _finish(id, END_CLOSE, res, rem, fee, payout, 0);
        if (payout > 0) usdg.safeTransfer(to, payout);
    }

    /// @notice From maturity, anyone settles. An auto-rolling swap opens its next term at once when the rate is
    ///         within its roll limit, the pool takes it and the margin covers it; otherwise everything is credited to
    ///         the owner.
    function settle(uint256 id) external nonReentrant returns (uint256 newId) {
        Position storage p = _positions[id];
        if (p.openedAt == 0) revert Nothing();
        if (block.timestamp < p.maturity) revert NotMatured();
        if (p.auctionAt != 0) revert InAuction();
        address owner_ = positions.holderOf(id);
        int256 res = result(id);
        (uint256 cash, uint256 short) = _realize(id, p, res, 0);
        if (short > 0 && _tokens[id].length > 0) revert NeedsLiquidation(short);
        if (p.autoRoll) newId = _roll(id, p, owner_, cash);
        if (newId == 0) {
            owed[owner_] += cash;
            _returnTokens(id, owner_, true);
        }
        _finish(id, END_SETTLE, res, 0, 0, newId == 0 ? cash : 0, short);
    }

    /// @notice Anyone closes a swap at the market once its loss reaches its loss limit, for a small tip.
    function stop(uint256 id) external nonReentrant {
        Position storage p = _positions[id];
        if (p.openedAt == 0) revert Nothing();
        if (p.maturity <= block.timestamp) revert Matured();
        (int256 res, int256 rem, uint256 fee,) = closeValue(id);
        int256 loss = -(res + rem - int256(fee));
        if (loss < int256(uint256(p.lossLimit))) revert LossLimitNotReached(loss);
        address owner_ = positions.holderOf(id);
        (uint256 cash, uint256 short) = _realize(id, p, res + rem, fee);
        if (short > 0) revert NeedsLiquidation(short);
        uint256 tip = cash < stopTip ? cash : stopTip;
        cash -= tip;
        owed[owner_] += cash;
        _returnTokens(id, owner_, true);
        _finish(id, END_STOP, res, rem, fee, cash, 0);
        if (tip > 0) usdg.safeTransfer(msg.sender, tip);
    }

    // ---------- liquidation ----------

    /// @notice Anyone starts the auction of a swap below maintenance, or of one not settled a day after maturity.
    function startAuction(uint256 id) external {
        Position storage p = _positions[id];
        if (p.openedAt == 0) revert Nothing();
        if (p.auctionAt != 0) revert InAuction();
        int256 eq = equity(id);
        uint256 mm = maintenance(id);
        if (eq >= int256(mm) && block.timestamp < p.maturity + SETTLE_GRACE) revert Healthy();
        p.auctionAt = uint40(block.timestamp);
        emit AuctionStarted(id, eq, mm);
    }

    function cancelAuction(uint256 id) external {
        Position storage p = _positions[id];
        if (p.auctionAt == 0) revert NotInAuction();
        if (!healthy(id) || block.timestamp >= p.maturity + SETTLE_GRACE) revert NeedsLiquidation(0);
        p.auctionAt = 0;
        emit AuctionCancelled(id);
    }

    /// @notice How far into its auction a swap is, 0 to 1 (WAD): the share of the maximum discount and bonus.
    function auctionProgress(uint256 id) public view returns (uint256) {
        uint40 a = _positions[id].auctionAt;
        if (a == 0) return 0;
        uint256 e = block.timestamp - a;
        return e >= auctionDuration ? WAD : (e * WAD) / auctionDuration;
    }

    /// @notice Liquidates a swap in auction: the liquidator buys its stock margin at the price less the discount
    ///         reached, the swap closes at the market, and the liquidator takes the bonus reached out of what is left.
    ///         The rest goes to the owner; a shortfall is the pool's. `maxPay` caps the USDG the liquidator pays.
    function liquidate(uint256 id, uint256 maxPay) external nonReentrant returns (uint256 bonus) {
        Position storage p = _positions[id];
        if (p.auctionAt == 0) revert NotInAuction();
        uint256 d = auctionProgress(id);
        address owner_ = positions.holderOf(id);
        uint256 paid = SwapsExt.sellTokens(_tokens, collateral, owedToken, id, owner_, msg.sender, uint256(discountMaxBps) * d / WAD, assets, usdg);
        p.margin += paid;
        if (paid > maxPay) revert Slippage(paid);
        (int256 res, int256 rem, uint256 fee,) = closeValue(id);
        (uint256 cash, uint256 short) = _realize(id, p, res + rem, fee);
        bonus = Math.mulDiv(p.notional, uint256(bonusMaxBps) * d, 10_000 * WAD);
        if (bonus > cash) bonus = cash;
        cash -= bonus;
        owed[owner_] += cash;
        _finish(id, END_LIQUIDATE, res, rem, fee, cash, short);
        emit Liquidated(id, msg.sender, bonus, paid);
        if (bonus > 0) usdg.safeTransfer(msg.sender, bonus);
    }

    // ---------- claims ----------

    function claim(address to) external nonReentrant returns (uint256 amount) {
        amount = owed[msg.sender];
        if (amount == 0) revert Nothing();
        owed[msg.sender] = 0;
        usdg.safeTransfer(to, amount);
        emit Claimed(msg.sender, address(usdg), to, amount);
    }

    function claimToken(address token, address to) external nonReentrant returns (uint256 amount) {
        amount = owedToken[msg.sender][token];
        if (amount == 0) revert Nothing();
        owedToken[msg.sender][token] = 0;
        IERC20(token).safeTransfer(to, amount);
        emit Claimed(msg.sender, token, to, amount);
    }

    // ---------- internals ----------

    /// @dev Ends the swap's place in the pool and turns everything into USDG here: margin, the Morpho deposit of an
    ///      earn position, the trader's gain from the pool or its loss to the pool, then the fee. Returns the USDG
    ///      left for the owner and any loss the USDG could not cover.
    function _realize(uint256, Position storage p, int256 gross, uint256 fee) internal returns (uint256 cash, uint256 short) {
        pools.unbook(p.pool, p.payFixed, p.notional, p.rate, p.openIndex, p.openedAt);
        cash = p.margin;
        if (p.earnShares > 0) {
            (uint256 got,) = morpho.withdraw(oracle.params(p.market), 0, p.earnShares, address(this), address(this));
            cash += got;
        }
        uint256 toPool;
        if (gross > 0) {
            cash += pools.pay(p.pool, address(this), uint256(gross));
        } else if (gross < 0) {
            uint256 loss = uint256(-gross);
            uint256 take = loss < cash ? loss : cash;
            cash -= take;
            toPool = take;
            short = loss - take;
        }
        uint256 f = fee < cash ? fee : cash;
        cash -= f;
        toPool += f;
        if (toPool > 0) {
            usdg.safeTransfer(address(pools), toPool);
            pools.collect(p.pool, toPool, f);
        }
        p.margin = 0;
        p.earnShares = 0;
        oracle.poke(p.market);
    }

    /// @dev Opens the next term from a settled swap, or returns 0 when it should not (rate past the roll limit, the
    ///      market not taking risk, the pool full, a linked loan repaid, not enough margin).
    function _roll(uint256 oldId, Position storage p, address owner_, uint256 cash) internal returns (uint256 newId) {
        SwapsExt.RollIn memory r = SwapsExt.RollIn(
            p.pool, p.market, p.side, p.term, p.payFixed, p.earn, p.loanOwner, p.notional, p.rollLimit, cash,
            p.earn ? 0 : SwapsExt.tokensValue(_tokens, collateral, oldId, assets), minNotional, imBand, imFloor
        );
        (uint256 n, uint256 rate, uint256 fee, uint256 margin) = SwapsExt.planRoll(r, pools, oracle);
        if (n == 0) return 0;
        Position memory q = _new(p.pool, p.payFixed, n, rate, margin);
        q.earn = p.earn;
        q.autoRoll = true;
        q.rollLimit = p.rollLimit;
        q.loanOwner = p.loanOwner;
        q.lossLimit = p.earn ? uint128(n) : (p.lossLimit == 0 ? uint128(margin) : p.lossLimit);
        if (p.earn) (, q.earnShares) = morpho.supply(oracle.params(p.market), n, 0, address(this), "");
        newId = _start(q, owner_, fee);
        SwapsExt.releaseTokens(_tokens, collateral, owedToken, oldId, address(0), SwapsExt.MOVE, newId);
        emit Rolled(oldId, newId);
    }

    function _returnTokens(uint256 id, address to, bool credit) internal {
        SwapsExt.releaseTokens(_tokens, collateral, owedToken, id, to, credit ? SwapsExt.CREDIT : SwapsExt.SEND, 0);
    }

    function _finish(uint256 id, uint8 how, int256 res, int256 rem, uint256 fee, uint256 payout, uint256 short) internal {
        emit Ended(id, how, res, rem, fee, payout, short);
        delete _positions[id];
        positions.burn(id);
    }

    function _dropToken(uint256 id, address token) internal {
        address[] storage ts = _tokens[id];
        for (uint256 k; k < ts.length; k++) {
            if (ts[k] == token) {
                ts[k] = ts[ts.length - 1];
                ts.pop();
                return;
            }
        }
    }

    function _maybeCancel(uint256 id, Position storage p) internal {
        if (p.auctionAt != 0 && block.timestamp < p.maturity + SETTLE_GRACE && healthy(id)) {
            p.auctionAt = 0;
            emit AuctionCancelled(id);
        }
    }

    function _live(uint256 id) internal view returns (Position storage p) {
        p = _positions[id];
        if (p.openedAt == 0) revert Nothing();
    }

    function _owned(uint256 id) internal view returns (Position storage p) {
        p = _live(id);
        if (!positions.isAuthorized(msg.sender, id)) revert NotOwnerOf(id);
    }
}
