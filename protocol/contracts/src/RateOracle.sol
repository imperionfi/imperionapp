// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ImperionAuth} from "./governance/ImperionAuth.sol";
import {MorphoMath} from "./libraries/MorphoMath.sol";
import {IMorpho, IIrm, IMorphoOracle, MarketParams, Market} from "./interfaces/IMorpho.sol";

/// @title RateOracle
/// @notice Morpho's real USDG rates, read from Morpho's own state. For every listed Morpho market it gives:
///         - the borrow index and the supply index now (the price of one Morpho share, interest accrued to this
///           block), which every Imperion swap settles against: the floating leg is the change of an index;
///         - the spot rates: what borrowers pay and lenders earn per year at this moment;
///         - the time-averaged rate: what the index actually grew by over the last `window` (6 hours to start), as a
///           yearly rate. This is the rate Imperion prices against. One large borrow lifts the spot rate at once but adds
///           to the average only for as long as it is held and paid for, so a spike for a block moves it by nothing.
///         Observations of both indices are kept in a ring of 96, written by `poke` at most once per window / 48.
///         Every Imperion contract pokes when it is used and the keeper pokes too, but nothing depends on it: with no
///         poke the average simply covers a longer stretch.
///         The timelock lists a market (only one that lends USDG, with a rate model Morpho enabled); the guardian can
///         halt one at once.
contract RateOracle is ImperionAuth {
    uint8 public constant BORROW = 0;
    uint8 public constant SUPPLY = 1;

    IMorpho public immutable morpho;
    address public immutable usdg;

    uint256 public constant OBS = 96;

    // what status() answers: OK, or why a market takes no new risk right now
    uint8 public constant OK = 0;
    uint8 public constant NOT_LISTED = 1;
    uint8 public constant HALTED = 2;
    uint8 public constant RATE_MODEL_DOWN = 3;
    uint8 public constant NOT_READY = 4;
    uint8 public constant PRICE_ORACLE_DOWN = 5;
    uint8 public constant RATE_JUMP = 6;
    uint8 public constant LOSS = 7;

    uint64 public constant MIN_JUMP = 0.05e18;
    uint64 public constant MAX_JUMP = 1e18;
    uint256 public constant LOSS_PAUSE = 1 days;
    uint32 public constant MIN_WINDOW = 1 hours;
    uint32 public constant MAX_WINDOW = 7 days;

    struct Info {
        bool listed;
        bool halted;
        uint16 head; // the next slot to write
        uint16 count;
        MarketParams params;
    }

    /// @dev 40 + 104 + 104 bits: an index stays far below 2^104 (it starts near 1e18).
    struct Obs {
        uint40 t;
        uint104 borrowIndex;
        uint104 supplyIndex;
    }

    mapping(bytes32 id => Info) internal _info;
    mapping(bytes32 id => Obs[OBS]) internal _obs;
    bytes32[] public markets;
    /// @notice The span the time-averaged rate covers.
    uint32 public window = 6 hours;
    /// @notice How far the rate at this moment may sit from the time-averaged rate before the breaker trips.
    uint64 public maxJump = 0.15e18;
    /// @notice Until when a market that took a loss (its supply index fell) takes no new risk.
    mapping(bytes32 id => uint256) public lossUntil;

    event Listed(bytes32 indexed id, address collateral, uint256 lltv);
    event Delisted(bytes32 indexed id);
    event Halted(bytes32 indexed id, bool halted);
    event WindowSet(uint32 window);
    event MaxJumpSet(uint64 maxJump);
    event LossSeen(bytes32 indexed id, uint256 supplyIndexBefore, uint256 supplyIndexNow);
    event Observed(bytes32 indexed id, uint256 borrowIndex, uint256 supplyIndex);

    error NotUsdg(address loanToken);
    error NotCreated(bytes32 id);
    error BadId(bytes32 id);
    error IrmNotEnabled(address irm);
    error NotListed(bytes32 id);
    error BadSide();
    error BadWindow();

    constructor(address owner_, address guardian_, IMorpho morpho_, address usdg_) ImperionAuth(owner_, guardian_) {
        if (address(morpho_) == address(0) || usdg_ == address(0)) revert ZeroAddress();
        morpho = morpho_;
        usdg = usdg_;
    }

    // ---------- listing ----------

    /// @notice List a Morpho market. Its parameters are read from Morpho and must hash to the id, lend USDG, and use a
    ///         rate model Morpho enabled; the market must exist.
    function list(bytes32 id) external onlyOwner {
        MarketParams memory p = morpho.idToMarketParams(id);
        if (keccak256(abi.encode(p)) != id) revert BadId(id);
        if (p.loanToken != usdg) revert NotUsdg(p.loanToken);
        if (p.irm == address(0) || !morpho.isIrmEnabled(p.irm)) revert IrmNotEnabled(p.irm);
        if (morpho.market(id).lastUpdate == 0) revert NotCreated(id);
        Info storage i = _info[id];
        if (i.params.loanToken == address(0)) markets.push(id);
        i.listed = true;
        i.params = p;
        _onList(id);
        emit Listed(id, p.collateralToken, p.lltv);
    }

    function delist(bytes32 id) external onlyOwner {
        if (!_info[id].listed) revert NotListed(id);
        _info[id].listed = false;
        emit Delisted(id);
    }

    /// @notice The guardian (or the timelock) halts or resumes a market: a halted market takes no new risk.
    function setHalted(bytes32 id, bool halted) external onlyGuardian {
        if (_info[id].params.loanToken == address(0)) revert NotListed(id);
        _info[id].halted = halted;
        emit Halted(id, halted);
    }

    function isListed(bytes32 id) public view returns (bool) {
        return _info[id].listed;
    }

    function params(bytes32 id) public view returns (MarketParams memory) {
        return _info[id].params;
    }

    function marketCount() external view returns (uint256) {
        return markets.length;
    }

    // ---------- the rate, read from Morpho ----------

    /// @notice Morpho's state with interest accrued to this block.
    function marketNow(bytes32 id) public view returns (Market memory) {
        Info storage i = _info[id];
        if (i.params.loanToken == address(0)) revert NotListed(id);
        return MorphoMath.expected(morpho, id, i.params);
    }

    /// @notice Both indices now (1e18 at a market's start; they only grow while interest accrues).
    function indices(bytes32 id) public view returns (uint256 borrowIndex, uint256 supplyIndex) {
        Market memory m = marketNow(id);
        return (MorphoMath.borrowIndex(m), MorphoMath.supplyIndex(m));
    }

    /// @notice One index: BORROW (what a loan pays) or SUPPLY (what a deposit earns).
    function index(bytes32 id, uint8 side) public view returns (uint256) {
        if (side > SUPPLY) revert BadSide();
        (uint256 b, uint256 s) = indices(id);
        return side == BORROW ? b : s;
    }

    /// @notice The rates at this moment, per year in WAD: the borrow rate Morpho's rate model gives at the current
    ///         utilization, and what lenders earn from it after Morpho's fee. Also the utilization, and Morpho's
    ///         borrowed and supplied totals.
    function spot(bytes32 id)
        public
        view
        returns (uint256 borrowApr, uint256 supplyApr, uint256 utilization, uint256 borrowed, uint256 supplied)
    {
        Market memory m = marketNow(id);
        uint256 perSecond = IIrm(_info[id].params.irm).borrowRateView(_info[id].params, m);
        borrowApr = perSecond * MorphoMath.YEAR;
        supplyApr = MorphoMath.supplyRate(perSecond, m) * MorphoMath.YEAR;
        utilization = MorphoMath.utilization(m);
        borrowed = m.totalBorrowAssets;
        supplied = m.totalSupplyAssets;
    }

    // ---------- status ----------

    /// @notice OK when the market may take new risk (new swaps, caps, rolls, liquidity leaving), else the reason.
    ///         Closing, settling, adding margin and liquidating never depend on it. The circuit breaker:
    ///         - HALTED: the guardian halted it;
    ///         - RATE_MODEL_DOWN: Morpho's rate model does not answer;
    ///         - PRICE_ORACLE_DOWN: the market's collateral price oracle does not answer, so Morpho itself can take no
    ///           borrows or liquidations there (the market is in effect paused);
    ///         - RATE_JUMP: the rate at this moment is more than `maxJump` away from the time-averaged rate;
    ///         - LOSS: the supply index fell (bad debt written off) within the last day;
    ///         - NOT_READY: the average does not cover a quarter of the window yet.
    function status(bytes32 id) public view virtual returns (uint8) {
        Info storage i = _info[id];
        if (!i.listed) return NOT_LISTED;
        if (i.halted) return HALTED;
        (bool ok, Market memory m) = _tryNow(id);
        if (!ok) return RATE_MODEL_DOWN;
        if (!_priceOk(i.params.oracle)) return PRICE_ORACLE_DOWN;
        if (block.timestamp < lossUntil[id] || _supplyFell(id, MorphoMath.supplyIndex(m))) return LOSS;
        (uint256 avg,, bool ready) = twar(id, BORROW);
        if (!ready) return NOT_READY;
        uint256 spotApr;
        try IIrm(i.params.irm).borrowRateView(i.params, m) returns (uint256 r) {
            spotApr = r * MorphoMath.YEAR;
        } catch {
            return RATE_MODEL_DOWN;
        }
        if ((spotApr > avg ? spotApr - avg : avg - spotApr) > maxJump) return RATE_JUMP;
        return OK;
    }

    function setMaxJump(uint64 j) external onlyOwner {
        if (j < MIN_JUMP || j > MAX_JUMP) revert BadWindow();
        maxJump = j;
        emit MaxJumpSet(j);
    }

    function _priceOk(address o) internal view returns (bool) {
        if (o.code.length == 0) return false;
        try IMorphoOracle(o).price() returns (uint256 p) {
            return p > 0;
        } catch {
            return false;
        }
    }

    /// @dev The supply index now below the newest observation (more than rounding): lenders took a loss.
    function _supplyFell(bytes32 id, uint256 sNow) internal view returns (bool) {
        Info storage i = _info[id];
        if (i.count == 0) return false;
        uint256 last = _obs[id][(i.head + OBS - 1) % OBS].supplyIndex;
        return sNow + sNow / 1e9 < last;
    }

    // ---------- the time-averaged rate ----------

    function setWindow(uint32 w) external onlyOwner {
        if (w < MIN_WINDOW || w > MAX_WINDOW) revert BadWindow();
        window = w;
        emit WindowSet(w);
    }

    /// @notice Writes an observation of both indices when the last one is at least window / 48 old. Never reverts for
    ///         a listed market whose rate model fails (it just writes nothing), so callers can always poke.
    function poke(bytes32 id) public returns (bool written) {
        Info storage i = _info[id];
        if (!i.listed) return false;
        (bool ok, Market memory m) = _tryNow(id);
        if (!ok) return false;
        uint256 s = MorphoMath.supplyIndex(m);
        if (_supplyFell(id, s) && lossUntil[id] < block.timestamp) {
            lossUntil[id] = block.timestamp + LOSS_PAUSE;
            emit LossSeen(id, _obs[id][(i.head + OBS - 1) % OBS].supplyIndex, s);
        }
        if (i.count > 0 && block.timestamp - _obs[id][(i.head + OBS - 1) % OBS].t < window / 48) return false;
        _write(id, MorphoMath.borrowIndex(m), s);
        return true;
    }

    /// @notice The yearly rate one side's index grew at since the newest observation at least `window` old (or the
    ///         oldest one kept, when none is that old), the time it covers, and whether it covers at least a quarter of
    ///         the window (`ready`; Imperion quotes nothing on an average that is not ready). Zero when the index fell.
    function twar(bytes32 id, uint8 side) public view returns (uint256 apr, uint256 span, bool ready) {
        if (side > SUPPLY) revert BadSide();
        Info storage i = _info[id];
        if (i.count == 0) return (0, 0, false);
        Obs memory o = _observationBefore(id, i, block.timestamp - window);
        span = block.timestamp - o.t;
        ready = span >= window / 4;
        if (span == 0) return (0, 0, false);
        uint256 then_ = side == BORROW ? o.borrowIndex : o.supplyIndex;
        uint256 now_ = index(id, side);
        if (now_ <= then_) return (0, span, ready);
        apr = Math.mulDiv(now_ - then_, MorphoMath.WAD * MorphoMath.YEAR, then_ * span);
    }

    function observation(bytes32 id, uint256 k) external view returns (Obs memory) {
        Info storage i = _info[id];
        return _obs[id][(i.head + OBS - i.count + k) % OBS];
    }

    function observationCount(bytes32 id) external view returns (uint256) {
        return _info[id].count;
    }

    /// @dev The newest observation with t <= target, by binary search over the ring (oldest to newest); the oldest
    ///      when none is that old.
    function _observationBefore(bytes32 id, Info storage i, uint256 target) internal view returns (Obs memory) {
        uint256 start = (i.head + OBS - i.count) % OBS;
        Obs memory first = _obs[id][start];
        if (first.t > target) return first;
        uint256 lo = 0;
        uint256 hi = i.count - 1;
        while (lo < hi) {
            uint256 mid = (lo + hi + 1) / 2;
            if (_obs[id][(start + mid) % OBS].t <= target) lo = mid;
            else hi = mid - 1;
        }
        return _obs[id][(start + lo) % OBS];
    }

    function _write(bytes32 id, uint256 b, uint256 s) internal {
        Info storage i = _info[id];
        _obs[id][i.head] = Obs(uint40(block.timestamp), uint104(b), uint104(s));
        i.head = uint16((i.head + 1) % OBS);
        if (i.count < OBS) i.count += 1;
        emit Observed(id, b, s);
    }

    /// @dev Morpho's state now, or ok = false when the rate model reverts.
    function _tryNow(bytes32 id) internal view returns (bool ok, Market memory m) {
        MarketParams memory p = _info[id].params;
        m = morpho.market(id);
        uint256 rate;
        if (block.timestamp != m.lastUpdate && m.totalBorrowAssets != 0) {
            try IIrm(p.irm).borrowRateView(p, m) returns (uint256 r) {
                rate = r;
            } catch {
                return (false, m);
            }
        }
        return (true, MorphoMath.accrue(m, p, rate));
    }

    // ---------- Morpho positions ----------

    /// @notice What `who` owes on a market now, rounded up as Morpho charges on repay.
    function debtOf(bytes32 id, address who) external view returns (uint256) {
        Market memory m = marketNow(id);
        uint256 shares = morpho.position(id, who).borrowShares;
        return Math.mulDiv(shares, uint256(m.totalBorrowAssets) + 1, uint256(m.totalBorrowShares) + 1e6, Math.Rounding.Ceil);
    }

    /// @notice What `shares` of a market's supply are worth now, rounded down as Morpho pays on withdraw.
    function depositOf(bytes32 id, uint256 shares) external view returns (uint256) {
        Market memory m = marketNow(id);
        return MorphoMath.toAssetsDown(shares, m.totalSupplyAssets, m.totalSupplyShares);
    }

    function _onList(bytes32 id) internal {
        Info storage i = _info[id];
        if (i.count > 0 && block.timestamp - _obs[id][(i.head + OBS - 1) % OBS].t < window / 48) return;
        (uint256 b, uint256 s) = indices(id);
        _write(id, b, s);
    }
}
