// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SignedMath} from "@openzeppelin/contracts/utils/math/SignedMath.sol";
import {ImperionAuth} from "./governance/ImperionAuth.sol";
import {RateOracle} from "./RateOracle.sol";

/// @title RatePools
/// @notice The other side of every Imperion swap and cap, and the price of a fixed rate.
///
///         There is one pool for each Morpho market, side (the borrow rate or the supply rate) and term (7, 30, 90 or
///         180 days; no pool can run longer than 180). A pool holds USDG from liquidity vaults and takes the opposite
///         side of every trade on it.
///
///         The price. Liquidity sits in a band of `width` around the market's time-averaged rate (RateOracle), and
///         the band moves with that rate every block, so the liquidity is always around the current rate with no
///         keeper. Where in the band the price sits depends on the pool's imbalance E (fixed-rate payers' notional
///         less receivers'), against its capacity K:
///             rate(E) = average rate + width * E / K,  K = value * 365 days / (stress * term)
///         K is the imbalance the pool's whole value covers if the rate moves by `stress` for a full term. A trade from
///         E0 to E1 gets the average of the line between them: average rate + width * (E0 + E1) / (2K). No trade may
///         take |E| past K, except one that brings it closer to zero. Each trade also pays an upfront fee of
///         `feeRate` a year on its notional for its term, which stays in the pool.
///
///         Value. A pool's value is its USDG plus what its open swaps owe it net (both legs of every swap, summed with
///         four running totals per side, so it costs the same with one swap or a million), less the premium of its
///         caps not yet earned. Vault shares are priced on it. Liquidity can leave only from what is free: value less
///         what the imbalance could lose in the stress move and what caps could pay at most.
///
///         Every rule's bounds are fixed in this code; the timelock changes values inside them.
contract RatePools is ImperionAuth, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;
    uint256 internal constant SCALE = 1e36;
    uint256 internal constant VIRTUAL_SHARES = 1e6;

    uint64 public constant MIN_WIDTH = 0.005e18;
    uint64 public constant MAX_WIDTH = 0.2e18;
    uint64 public constant MIN_STRESS = 0.05e18;
    uint64 public constant MAX_STRESS = 1e18;
    uint64 public constant MAX_FEE_RATE = 0.01e18;
    uint16 public constant MAX_OI_CAP_BPS = 5000;
    uint16 public constant MAX_PROTOCOL_SHARE_BPS = 2000;
    uint32 public constant MIN_TERM = 1 days;
    /// @dev The longest term sets how long a clean wind-down takes: no swap or cap opens for longer than this.
    uint32 public constant MAX_TERM = 180 days;

    struct Agg {
        uint256 notional; // sum of notionals
        uint256 nOverI; // sum of notional * 1e36 / index at open
        uint256 nr; // sum of notional * rate
        uint256 nrt; // sum of notional * rate * opening time
    }

    struct Pool {
        bytes32 market;
        uint8 side;
        uint32 term;
        bool active;
        uint64 width;
        uint64 stress;
        uint64 feeRate;
        uint256 cash;
        uint256 shares;
        uint256 capReserve;
        uint256 capA; // sum of premium * end / duration
        uint256 capB; // sum of premium / duration, scaled by WAD
        uint256 fees; // every fee and premium this pool kept, for the record
        Agg pay; // traders paying the fixed rate
        Agg recv; // traders receiving the fixed rate
    }

    IERC20 public immutable usdg;
    RateOracle public immutable oracle;
    address public swaps;
    address public caps;
    mapping(address => bool) public isVault;
    uint16 public oiCapBps = 1000;
    uint16 public protocolShareBps;
    address public treasury;

    mapping(bytes32 id => Pool) internal _pools;
    bytes32[] public poolIds;
    mapping(bytes32 id => mapping(address vault => uint256)) public sharesOf;
    /// @notice Open notional of every pool on one Morpho market and side, against Morpho's size.
    mapping(bytes32 market => mapping(uint8 side => uint256)) public grossNotional;

    event PoolCreated(bytes32 indexed id, bytes32 indexed market, uint8 side, uint32 term);
    event PoolSet(bytes32 indexed id, uint64 width, uint64 stress, uint64 feeRate);
    event PoolActive(bytes32 indexed id, bool active);
    event DesksSet(address swaps, address caps);
    event VaultSet(address indexed vault, bool allowed);
    event OiCapSet(uint16 bps);
    event ProtocolShareSet(uint16 bps, address treasury);
    event Deposited(bytes32 indexed id, address indexed vault, uint256 assets, uint256 shares);
    event Withdrawn(bytes32 indexed id, address indexed vault, address to, uint256 assets, uint256 shares);
    event Booked(bytes32 indexed id, bool payFixed, uint256 notional, uint256 rate, bool open);
    event Collected(bytes32 indexed id, uint256 amount, uint256 fee, uint256 toTreasury);
    event Paid(bytes32 indexed id, address indexed to, uint256 amount, uint256 shortfall);
    event CapReserved(bytes32 indexed id, uint256 reserve, uint256 premium, uint256 end);
    event CapReleased(bytes32 indexed id, uint256 reserve, uint256 payout);

    error NotSwaps();
    error NotCaps();
    error NotVault();
    error Exists(bytes32 id);
    error NoPool(bytes32 id);
    error Inactive(bytes32 id);
    error BadParams();
    error AlreadySet();
    error MarketNotOk(uint8 status);
    error NoLiquidity();
    error OverCapacity(uint256 capacity);
    error OverMarketCap(uint256 cap);
    error NotFree(uint256 free);
    error ZeroAmount();

    modifier onlySwaps() {
        if (msg.sender != swaps) revert NotSwaps();
        _;
    }

    modifier onlyCaps() {
        if (msg.sender != caps) revert NotCaps();
        _;
    }

    constructor(address owner_, address guardian_, IERC20 usdg_, RateOracle oracle_) ImperionAuth(owner_, guardian_) {
        if (address(usdg_) == address(0) || address(oracle_) == address(0)) revert ZeroAddress();
        usdg = usdg_;
        oracle = oracle_;
    }

    // ---------- configuration (the timelock) ----------

    /// @notice The swaps and caps contracts, set once.
    function setDesks(address swaps_, address caps_) external onlyOwner {
        if (swaps != address(0)) revert AlreadySet();
        if (swaps_ == address(0) || caps_ == address(0)) revert ZeroAddress();
        swaps = swaps_;
        caps = caps_;
        emit DesksSet(swaps_, caps_);
    }

    function setVault(address vault, bool allowed) external onlyOwner {
        isVault[vault] = allowed;
        emit VaultSet(vault, allowed);
    }

    function setOiCap(uint16 bps) external onlyOwner {
        if (bps > MAX_OI_CAP_BPS) revert BadParams();
        oiCapBps = bps;
        emit OiCapSet(bps);
    }

    function setProtocolShare(uint16 bps, address treasury_) external onlyOwner {
        if (bps > MAX_PROTOCOL_SHARE_BPS || (bps > 0 && treasury_ == address(0))) revert BadParams();
        protocolShareBps = bps;
        treasury = treasury_;
        emit ProtocolShareSet(bps, treasury_);
    }

    function createPool(bytes32 market, uint8 side, uint32 term, uint64 width, uint64 stress, uint64 feeRate)
        external
        onlyOwner
        returns (bytes32 id)
    {
        if (!oracle.isListed(market) || side > 1 || term < MIN_TERM || term > MAX_TERM) revert BadParams();
        id = poolId(market, side, term);
        if (_pools[id].term != 0) revert Exists(id);
        Pool storage p = _pools[id];
        p.market = market;
        p.side = side;
        p.term = term;
        p.active = true;
        poolIds.push(id);
        _set(p, id, width, stress, feeRate);
        emit PoolCreated(id, market, side, term);
    }

    function setPool(bytes32 id, uint64 width, uint64 stress, uint64 feeRate) external onlyOwner {
        _set(_pool(id), id, width, stress, feeRate);
    }

    /// @notice The guardian (or the timelock) stops a pool taking new trades, or lets it again.
    function setActive(bytes32 id, bool active) external onlyGuardian {
        _pool(id).active = active;
        emit PoolActive(id, active);
    }

    function _set(Pool storage p, bytes32 id, uint64 width, uint64 stress, uint64 feeRate) internal {
        if (width < MIN_WIDTH || width > MAX_WIDTH || stress < MIN_STRESS || stress > MAX_STRESS || feeRate > MAX_FEE_RATE) {
            revert BadParams();
        }
        p.width = width;
        p.stress = stress;
        p.feeRate = feeRate;
        emit PoolSet(id, width, stress, feeRate);
    }

    // ---------- views ----------

    function poolId(bytes32 market, uint8 side, uint32 term) public pure returns (bytes32) {
        return keccak256(abi.encode(market, side, term));
    }

    function poolCount() external view returns (uint256) {
        return poolIds.length;
    }

    function info(bytes32 id) external view returns (bytes32 market, uint8 side, uint32 term, bool active) {
        Pool storage p = _pool(id);
        return (p.market, p.side, p.term, p.active);
    }

    struct PoolView {
        bytes32 market;
        uint8 side;
        uint32 term;
        bool active;
        uint64 width;
        uint64 stress;
        uint64 feeRate;
        uint256 cash;
        uint256 shares;
        uint256 capReserve;
        uint256 fees;
        uint256 payNotional;
        uint256 recvNotional;
    }

    function pool(bytes32 id) external view returns (PoolView memory v) {
        Pool storage p = _pool(id);
        v = PoolView(
            p.market, p.side, p.term, p.active, p.width, p.stress, p.feeRate, p.cash, p.shares, p.capReserve, p.fees,
            p.pay.notional, p.recv.notional
        );
    }

    /// @notice Fixed-rate payers' notional less receivers'.
    function imbalance(bytes32 id) public view returns (int256) {
        Pool storage p = _pool(id);
        return int256(p.pay.notional) - int256(p.recv.notional);
    }

    /// @notice What the open swaps owe the pool net, both legs to this second (negative: the pool owes). Each total is
    ///         rounded against the pool, so this never reads more than the swaps will really pay it.
    function openResult(bytes32 id) public view returns (int256) {
        Pool storage p = _pool(id);
        uint256 i = oracle.index(p.market, p.side);
        return (int256(_fixed(p.pay, false)) - int256(_float(p.pay, i, true)))
            + (int256(_float(p.recv, i, false)) - int256(_fixed(p.recv, true)));
    }

    /// @notice Cap premium not yet earned (it is earned evenly over each cap's term).
    function unearned(bytes32 id) public view returns (uint256) {
        Pool storage p = _pool(id);
        uint256 b = Math.mulDiv(p.capB, block.timestamp, WAD);
        return p.capA > b ? p.capA - b : 0;
    }

    /// @notice USDG plus what the open swaps owe net, less unearned cap premium. Can be negative after a large loss.
    function value(bytes32 id) public view returns (int256) {
        return int256(_pool(id).cash) + openResult(id) - int256(unearned(id));
    }

    /// @notice The largest imbalance the pool takes: its value covers a `stress` move for a whole term.
    function capacity(bytes32 id) public view returns (uint256) {
        Pool storage p = _pool(id);
        int256 v = value(id);
        if (v <= 0) return 0;
        return Math.mulDiv(uint256(v), YEAR * WAD, uint256(p.stress) * p.term);
    }

    /// @notice What the imbalance could lose in a `stress` move over a full term, plus the most caps could pay.
    function required(bytes32 id) public view returns (uint256) {
        Pool storage p = _pool(id);
        uint256 e = SignedMath.abs(imbalance(id));
        return Math.mulDiv(e, uint256(p.stress) * p.term, YEAR * WAD, Math.Rounding.Ceil) + p.capReserve;
    }

    /// @notice What liquidity may leave: value less what is required, and never more USDG than is not reserved.
    function free(bytes32 id) public view returns (uint256) {
        Pool storage p = _pool(id);
        int256 v = value(id);
        uint256 req = required(id);
        if (v <= int256(req)) return 0;
        uint256 f = uint256(v) - req;
        uint256 c = p.cash > p.capReserve ? p.cash - p.capReserve : 0;
        return f < c ? f : c;
    }

    /// @notice The price of a fixed rate with no size: average rate + width * E / K. What the expected-rate feed
    ///         publishes. `ready` is false while the average does not cover enough time or there is no liquidity.
    function mid(bytes32 id) public view returns (uint256 rate, bool ready) {
        Pool storage p = _pool(id);
        (uint256 avg,, bool r) = oracle.twar(p.market, p.side);
        int256 e = imbalance(id);
        uint256 k = capacity(id);
        rate = _price(avg, p.width, e, e, k);
        ready = r && k > 0;
    }

    /// @notice The fixed rate and the upfront fee for a new swap of `notional`.
    function quote(bytes32 id, bool payFixed, uint256 notional) public view returns (uint256 rate, uint256 fee) {
        Pool storage p = _pool(id);
        if (!p.active) revert Inactive(id);
        uint8 s = oracle.status(p.market);
        if (s != 0) revert MarketNotOk(s);
        (uint256 avg,,) = oracle.twar(p.market, p.side);
        uint256 k = capacity(id);
        if (k == 0) revert NoLiquidity();
        int256 e0 = imbalance(id);
        int256 e1 = payFixed ? e0 + int256(notional) : e0 - int256(notional);
        if (SignedMath.abs(e1) > k && SignedMath.abs(e1) > SignedMath.abs(e0)) revert OverCapacity(k);
        rate = _price(avg, p.width, e0, e1, k);
        fee = feeFor(id, notional, p.term);
    }

    /// @notice The rate a swap closes at before its term ends: the price of the opposite trade, for any size (closing
    ///         is never refused), and the fee for the time that was left.
    function unwindQuote(bytes32 id, bool payFixed, uint256 notional, uint256 remaining)
        public
        view
        returns (uint256 rate, uint256 fee)
    {
        Pool storage p = _pool(id);
        (uint256 avg,,) = oracle.twar(p.market, p.side);
        int256 e0 = imbalance(id);
        int256 e1 = payFixed ? e0 - int256(notional) : e0 + int256(notional);
        rate = _price(avg, p.width, e0, e1, capacity(id));
        fee = feeFor(id, notional, remaining);
    }

    function feeFor(bytes32 id, uint256 notional, uint256 duration) public view returns (uint256) {
        return Math.mulDiv(notional, uint256(_pool(id).feeRate) * duration, WAD * YEAR, Math.Rounding.Ceil);
    }

    /// @dev average + width * (e0 + e1) / (2k), the offset held inside +-width, never below zero.
    function _price(uint256 avg, uint64 width, int256 e0, int256 e1, uint256 k) internal pure returns (uint256) {
        int256 off;
        if (k == 0) {
            off = e0 + e1 > 0 ? int256(uint256(width)) : e0 + e1 < 0 ? -int256(uint256(width)) : int256(0);
        } else {
            off = (int256(uint256(width)) * (e0 + e1)) / (2 * int256(k));
            if (off > int256(uint256(width))) off = int256(uint256(width));
            if (off < -int256(uint256(width))) off = -int256(uint256(width));
        }
        int256 r = int256(avg) + off;
        return r > 0 ? uint256(r) : 0;
    }

    function _fixed(Agg storage a, bool up) internal view returns (uint256) {
        uint256 t = a.nr * block.timestamp;
        if (t <= a.nrt) return 0;
        return up ? Math.ceilDiv(t - a.nrt, WAD * YEAR) : (t - a.nrt) / (WAD * YEAR);
    }

    function _float(Agg storage a, uint256 i, bool up) internal view returns (uint256) {
        uint256 v = Math.mulDiv(a.nOverI, i, SCALE, up ? Math.Rounding.Ceil : Math.Rounding.Floor);
        // one unit per swap of slack for the floor taken when each swap's share of nOverI was added
        if (up && a.notional > 0) v += 1;
        return v > a.notional ? v - a.notional : 0;
    }

    function _pool(bytes32 id) internal view returns (Pool storage p) {
        p = _pools[id];
        if (p.term == 0) revert NoPool(id);
    }

    // ---------- liquidity (vaults) ----------

    function deposit(bytes32 id, uint256 assets) external nonReentrant returns (uint256 shares) {
        if (!isVault[msg.sender]) revert NotVault();
        if (assets == 0) revert ZeroAmount();
        Pool storage p = _pool(id);
        int256 v = value(id);
        if (v < 0) revert NoLiquidity();
        shares = Math.mulDiv(assets, p.shares + VIRTUAL_SHARES, uint256(v) + 1);
        usdg.safeTransferFrom(msg.sender, address(this), assets);
        p.cash += assets;
        p.shares += shares;
        sharesOf[id][msg.sender] += shares;
        emit Deposited(id, msg.sender, assets, shares);
    }

    /// @notice What `shares` of a pool are worth now.
    function assetsOf(bytes32 id, uint256 shares) public view returns (uint256) {
        Pool storage p = _pool(id);
        int256 v = value(id);
        if (v <= 0) return 0;
        return Math.mulDiv(shares, uint256(v) + 1, p.shares + VIRTUAL_SHARES);
    }

    /// @notice The shares that are worth at least `assets` now (rounded up).
    function sharesFor(bytes32 id, uint256 assets) public view returns (uint256) {
        Pool storage p = _pool(id);
        int256 v = value(id);
        if (v <= 0) return type(uint256).max;
        return Math.mulDiv(assets, p.shares + VIRTUAL_SHARES, uint256(v) + 1, Math.Rounding.Ceil);
    }

    function withdraw(bytes32 id, uint256 shares, address to) external nonReentrant returns (uint256 assets) {
        if (!isVault[msg.sender]) revert NotVault();
        Pool storage p = _pool(id);
        uint8 s = oracle.status(p.market);
        if (s != 0 && s != 4) revert MarketNotOk(s); // a market not ready yet holds no risk to run from
        assets = assetsOf(id, shares);
        if (assets == 0) revert ZeroAmount();
        uint256 f = free(id);
        if (assets > f) revert NotFree(f);
        sharesOf[id][msg.sender] -= shares;
        p.shares -= shares;
        p.cash -= assets;
        usdg.safeTransfer(to, assets);
        emit Withdrawn(id, msg.sender, to, assets, shares);
    }

    // ---------- swaps ----------

    /// @notice A swap opens: it joins the pool's totals. Refused past the open-interest cap of the Morpho market.
    function book(bytes32 id, bool payFixed, uint256 notional, uint256 rate, uint256 index, uint256 openedAt)
        external
        onlySwaps
    {
        Pool storage p = _pool(id);
        uint256 g = grossNotional[p.market][p.side] + notional;
        uint256 cap = marketCap(p.market, p.side);
        if (g > cap) revert OverMarketCap(cap);
        grossNotional[p.market][p.side] = g;
        _add(payFixed ? p.pay : p.recv, notional, rate, index, openedAt);
        emit Booked(id, payFixed, notional, rate, true);
    }

    /// @notice A swap ends (settled, closed or liquidated): exactly what it added leaves the totals.
    function unbook(bytes32 id, bool payFixed, uint256 notional, uint256 rate, uint256 index, uint256 openedAt)
        external
        onlySwaps
    {
        Pool storage p = _pool(id);
        grossNotional[p.market][p.side] -= notional;
        _sub(payFixed ? p.pay : p.recv, notional, rate, index, openedAt);
        emit Booked(id, payFixed, notional, rate, false);
    }

    /// @notice The open-interest cap of a Morpho market and side: `oiCapBps` of what Morpho has borrowed (borrow
    ///         side) or supplied (supply side) right now.
    function marketCap(bytes32 market, uint8 side) public view returns (uint256) {
        (,,, uint256 borrowed, uint256 supplied) = oracle.spot(market);
        return Math.mulDiv(side == 0 ? borrowed : supplied, oiCapBps, 10_000);
    }

    /// @notice USDG the swaps (or caps) contract already sent here. `fee` of it is a fee: part of that goes to the
    ///         treasury when a protocol share is set.
    function collect(bytes32 id, uint256 amount, uint256 fee) external {
        if (msg.sender != swaps && msg.sender != caps) revert NotSwaps();
        Pool storage p = _pool(id);
        uint256 toTreasury = protocolShareBps == 0 ? 0 : (fee * protocolShareBps) / 10_000;
        p.cash += amount - toTreasury;
        p.fees += fee - toTreasury;
        if (toTreasury > 0) usdg.safeTransfer(treasury, toTreasury);
        emit Collected(id, amount, fee, toTreasury);
    }

    /// @notice Pays a trader's gain from the pool. Pays what it holds when it holds less, and says how much was short.
    function pay(bytes32 id, address to, uint256 amount) external onlySwaps returns (uint256 paid) {
        paid = _payOut(_pool(id), id, to, amount);
    }

    function _payOut(Pool storage p, bytes32 id, address to, uint256 amount) internal returns (uint256 paid) {
        paid = amount < p.cash ? amount : p.cash;
        p.cash -= paid;
        if (paid > 0) usdg.safeTransfer(to, paid);
        emit Paid(id, to, paid, amount - paid);
    }

    // ---------- caps ----------

    /// @notice A cap is sold: its premium joins the pool (earned evenly over its term) and its largest possible payout
    ///         is set aside, out of free liquidity.
    function reserveCap(bytes32 id, uint256 reserve, uint256 premium, uint256 fee, uint256 end, uint256 duration)
        external
        onlyCaps
    {
        Pool storage p = _pool(id);
        uint256 f = free(id);
        if (reserve > f) revert NotFree(f);
        p.capReserve += reserve;
        p.capA += Math.mulDiv(premium, end, duration);
        p.capB += Math.mulDiv(premium, WAD, duration);
        emit CapReserved(id, reserve, premium, end);
        // the premium and fee arrive with the cap contract's transfer
        uint256 toTreasury = protocolShareBps == 0 ? 0 : (fee * protocolShareBps) / 10_000;
        p.cash += premium + fee - toTreasury;
        p.fees += premium + fee - toTreasury;
        if (toTreasury > 0) usdg.safeTransfer(treasury, toTreasury);
    }

    /// @notice A cap ends: its reserve is released, its premium leaves the unearned total, and its payout is paid.
    function releaseCap(bytes32 id, uint256 reserve, uint256 premium, uint256 end, uint256 duration, uint256 payout, address to)
        external
        onlyCaps
        returns (uint256 paid)
    {
        Pool storage p = _pool(id);
        p.capReserve -= reserve;
        uint256 a = Math.mulDiv(premium, end, duration);
        uint256 b = Math.mulDiv(premium, WAD, duration);
        p.capA = p.capA > a ? p.capA - a : 0;
        p.capB = p.capB > b ? p.capB - b : 0;
        emit CapReleased(id, reserve, payout);
        paid = _payOut(p, id, to, payout);
    }

    // ---------- totals ----------

    function _add(Agg storage a, uint256 n, uint256 rate, uint256 index, uint256 t) internal {
        a.notional += n;
        a.nOverI += Math.mulDiv(n, SCALE, index);
        a.nr += n * rate;
        a.nrt += n * rate * t;
    }

    function _sub(Agg storage a, uint256 n, uint256 rate, uint256 index, uint256 t) internal {
        a.notional -= n;
        a.nOverI -= Math.mulDiv(n, SCALE, index);
        a.nr -= n * rate;
        a.nrt -= n * rate * t;
    }
}
