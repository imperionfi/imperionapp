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
import {CapMath} from "./libraries/CapMath.sol";
import {SwapMath} from "./libraries/SwapMath.sol";

/// @title ImperionCaps
/// @notice Rate caps on Morpho's borrow rate: pay once, and for the term the cap pays back whatever Morpho charges above
///         your number, up to `BAND` (25% a year) above it.
///
///         A cap has a notional, a strike (a yearly rate) and a term. It records Morpho's borrow index when bought. At
///         the end it pays
///             notional * min(max(growth of the index - strike * time, 0), BAND * time)
///         where time is the term in years; so a borrower with that much debt never pays above the strike for the term,
///         as long as Morpho's average stays within 25 points above it. The pool that sells it sets that maximum aside
///         when the cap is sold, so every cap is paid in full.
///
///         The premium is the pool's price: a call spread on the term's average rate around the pool's fixed rate for
///         that term (CapMath), at the pool's volatility, plus the pool's fee. Each cap is a transferable token.
contract ImperionCaps is ImperionAuth, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;
    /// @notice The most a cap pays above its strike, per year.
    uint256 public constant BAND = 0.25e18;
    uint64 public constant MIN_VOL = 0.01e18;
    uint64 public constant MAX_VOL = 3e18;
    uint64 public constant DEFAULT_VOL = 0.1e18;

    struct Cap {
        bytes32 pool;
        bytes32 market;
        uint40 start;
        uint40 end;
        uint128 notional;
        uint128 strike;
        uint256 startIndex;
        uint128 premium;
        uint128 reserve;
    }

    struct Quote {
        uint256 forward;
        uint256 vol;
        uint256 premiumRate;
        uint256 premium;
        uint256 fee;
        uint256 maxPayout;
        uint32 term;
    }

    IERC20 public immutable usdg;
    RateOracle public immutable oracle;
    RatePools public immutable pools;
    ImperionPositions public immutable positions;

    mapping(bytes32 pool => uint64) internal _vol;
    mapping(uint256 id => Cap) internal _caps;
    mapping(address => uint256) public owed;
    uint256 public nextId = 1;

    event VolSet(bytes32 indexed pool, uint64 vol);
    event Bought(uint256 indexed id, address indexed owner, bytes32 indexed pool, uint256 notional, uint256 strike, uint256 premium, uint256 fee, uint256 startIndex, uint256 end);
    event Settled(uint256 indexed id, uint256 growth, uint256 payout);
    event Claimed(address indexed account, address to, uint256 amount);

    error NotBorrowPool();
    error MarketNotOk(uint8 status);
    error NotReady();
    error Premium(uint256 premium);
    error Expired();
    error BadParams();
    error NotEnded();
    error Nothing();

    constructor(address owner_, address guardian_, RatePools pools_) ImperionAuth(owner_, guardian_) {
        pools = pools_;
        oracle = pools_.oracle();
        usdg = pools_.usdg();
        positions = new ImperionPositions("Imperion Cap", "IMPRN-CAP");
    }

    /// @notice The normal volatility of a pool's rate, per year (10% to start, bounds 1% to 300%).
    function setVol(bytes32 pool, uint64 vol) external onlyOwner {
        if (vol < MIN_VOL || vol > MAX_VOL) revert BadParams();
        _vol[pool] = vol;
        emit VolSet(pool, vol);
    }

    function volOf(bytes32 pool) public view returns (uint256) {
        uint64 v = _vol[pool];
        return v == 0 ? DEFAULT_VOL : v;
    }

    /// @notice The premium of a cap bought now: notional, strike per year.
    function quote(bytes32 pool, uint256 notional, uint256 strike) public view returns (Quote memory q) {
        (bytes32 market, uint8 side, uint32 term, bool active) = pools.info(pool);
        if (side != 0) revert NotBorrowPool();
        if (!active) revert MarketNotOk(255);
        uint8 s = oracle.status(market);
        if (s != 0) revert MarketNotOk(s);
        (uint256 fwd, bool ready) = pools.mid(pool);
        if (!ready) revert NotReady();
        q.forward = fwd;
        q.term = term;
        q.vol = volOf(pool);
        q.premiumRate = CapMath.rate(fwd, strike, BAND, q.vol, term);
        q.premium = Math.mulDiv(notional, q.premiumRate * term, WAD * YEAR, Math.Rounding.Ceil);
        q.fee = pools.feeFor(pool, notional, term);
        q.maxPayout = Math.mulDiv(notional, BAND * term, WAD * YEAR, Math.Rounding.Ceil);
    }

    /// @notice Buys a cap: premium and fee are paid now, once.
    function buy(bytes32 pool, uint256 notional, uint256 strike, uint256 maxPremium, address to, uint256 deadline)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (block.timestamp > deadline) revert Expired();
        if (notional == 0 || strike > 2e18) revert BadParams();
        Quote memory q = quote(pool, notional, strike);
        if (q.premium + q.fee > maxPremium) revert Premium(q.premium + q.fee);
        (bytes32 market,,,) = pools.info(pool);
        oracle.poke(market);
        uint256 end = block.timestamp + q.term;
        usdg.safeTransferFrom(msg.sender, address(pools), q.premium + q.fee);
        pools.reserveCap(pool, q.maxPayout, q.premium, q.fee, end, q.term);
        id = nextId++;
        _caps[id] = Cap(pool, market, uint40(block.timestamp), uint40(end), uint128(notional), uint128(strike), oracle.index(market, 0), uint128(q.premium), uint128(q.maxPayout));
        positions.mint(to, id);
        emit Bought(id, to, pool, notional, strike, q.premium, q.fee, _caps[id].startIndex, end);
    }

    function cap(uint256 id) external view returns (Cap memory) {
        return _caps[id];
    }

    /// @notice What the cap would pay if it ended now: Morpho's interest above the strike, at most the band.
    function payoutNow(uint256 id) public view returns (uint256 payout, uint256 growth) {
        Cap storage c = _caps[id];
        if (c.start == 0) return (0, 0);
        uint256 i = oracle.index(c.market, 0);
        uint256 dt = block.timestamp - c.start;
        growth = SwapMath.floating(c.notional, c.startIndex, i, false);
        uint256 atStrike = SwapMath.fixedLeg(c.notional, c.strike, dt, true);
        payout = growth > atStrike ? growth - atStrike : 0;
        uint256 most = SwapMath.fixedLeg(c.notional, BAND, dt, false);
        if (payout > most) payout = most;
        if (payout > c.reserve) payout = c.reserve;
    }

    /// @notice From the end of its term anyone settles a cap; its payout is credited to the holder.
    function settle(uint256 id) external nonReentrant returns (uint256 payout) {
        Cap memory c = _caps[id];
        if (c.start == 0) revert Nothing();
        if (block.timestamp < c.end) revert NotEnded();
        uint256 growth;
        (payout, growth) = payoutNow(id);
        address holder = positions.holderOf(id);
        delete _caps[id];
        positions.burn(id);
        uint256 paid = pools.releaseCap(c.pool, c.reserve, c.premium, c.end, c.end - c.start, payout, address(this));
        owed[holder] += paid;
        emit Settled(id, growth, paid);
    }

    function claim(address to) external nonReentrant returns (uint256 amount) {
        amount = owed[msg.sender];
        if (amount == 0) revert Nothing();
        owed[msg.sender] = 0;
        usdg.safeTransfer(to, amount);
        emit Claimed(msg.sender, to, amount);
    }
}
