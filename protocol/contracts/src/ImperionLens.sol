// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {RateOracle} from "./RateOracle.sol";
import {RatePools} from "./RatePools.sol";
import {ImperionSwaps} from "./ImperionSwaps.sol";
import {IMorpho} from "./interfaces/IMorpho.sol";

/// @title ImperionLens
/// @notice Read-only answers for the site, the SDK and agents, each in one call: a wallet's Morpho loans, what locking
///         one would cost, and a lock seen together with the loan it covers. Nothing here changes state.
contract ImperionLens {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;

    RateOracle public immutable oracle;
    RatePools public immutable pools;
    ImperionSwaps public immutable swaps;
    IMorpho public immutable morpho;

    struct Loan {
        bytes32 market;
        uint256 borrowShares;
        /// what the wallet owes now, interest accrued to this block
        uint256 debt;
        /// collateral posted on Morpho, in the collateral token's units
        uint256 collateral;
        /// Morpho's borrow rate now and its time-averaged rate, per year
        uint256 borrowApr;
        uint256 avgBorrowApr;
    }

    struct LockQuote {
        bytes32 pool;
        uint32 term;
        /// the notional quoted: the wallet's debt when asked to size it, else the amount asked
        uint256 notional;
        uint256 debt;
        uint256 todayApr;
        uint256 avgApr;
        /// the fixed rate the lock would pay, per year
        uint256 lockedRate;
        uint256 fee;
        /// the interest of the term at the locked rate, plus the fee
        uint256 lockedCost;
        /// the interest of the term if Morpho's rate stayed where it is today
        uint256 costAtToday;
        uint256 initialMargin;
    }

    struct LockView {
        uint256 id;
        address holder;
        address loanOwner;
        bytes32 market;
        uint256 notional;
        uint256 lockedRate;
        uint256 debt;
        uint256 borrowApr;
        /// share of the loan the lock covers, WAD (capped at 1)
        uint256 covered;
        int256 result;
        int256 equity;
        uint256 maintenance;
        uint40 maturity;
        bool autoRoll;
        uint128 rollLimit;
    }

    struct EarnQuote {
        bytes32 pool;
        uint32 term;
        uint256 amount;
        uint256 fee;
        /// what goes into Morpho and earns the fixed rate
        uint256 deposit;
        uint256 fixedRate;
        /// the deposit plus the fixed interest for the term: what the position holds at maturity
        uint256 atEnd;
        uint256 todaySupplyApr;
        uint256 avgSupplyApr;
    }

    constructor(ImperionSwaps swaps_) {
        swaps = swaps_;
        oracle = swaps_.oracle();
        pools = swaps_.pools();
        morpho = oracle.morpho();
    }

    /// @notice A wallet's loan on one Morpho market.
    function loan(bytes32 market, address wallet) public view returns (Loan memory l) {
        l.market = market;
        l.borrowShares = morpho.position(market, wallet).borrowShares;
        l.collateral = morpho.position(market, wallet).collateral;
        l.debt = l.borrowShares == 0 ? 0 : oracle.debtOf(market, wallet);
        (l.borrowApr,,,,) = oracle.spot(market);
        (l.avgBorrowApr,,) = oracle.twar(market, 0);
    }

    /// @notice A wallet's loans on every market Imperion lists, those with debt only.
    function loans(address wallet) external view returns (Loan[] memory out) {
        uint256 n = oracle.marketCount();
        Loan[] memory all = new Loan[](n);
        uint256 k;
        for (uint256 i; i < n; i++) {
            bytes32 m = oracle.markets(i);
            if (!oracle.isListed(m) || morpho.position(m, wallet).borrowShares == 0) continue;
            all[k++] = loan(m, wallet);
        }
        out = new Loan[](k);
        for (uint256 i; i < k; i++) out[i] = all[i];
    }

    /// @notice What locking costs: `notional` 0 sizes the lock to `wallet`'s loan on the pool's market.
    function lockQuote(bytes32 pool, address wallet, uint256 notional) external view returns (LockQuote memory q) {
        (bytes32 market, uint8 side, uint32 term,) = pools.info(pool);
        require(side == 0, "not a borrow-rate pool");
        q.pool = pool;
        q.term = term;
        q.debt = wallet == address(0) ? 0 : oracle.debtOf(market, wallet);
        q.notional = notional == 0 ? q.debt : notional;
        (q.todayApr,,,,) = oracle.spot(market);
        (q.avgApr,,) = oracle.twar(market, 0);
        (q.lockedRate, q.fee) = pools.quote(pool, true, q.notional);
        q.lockedCost = Math.mulDiv(q.notional, q.lockedRate * term, WAD * YEAR) + q.fee;
        q.costAtToday = Math.mulDiv(q.notional, q.todayApr * term, WAD * YEAR);
        q.initialMargin = swaps.initialMargin(q.notional, term);
    }

    /// @notice Earning a fixed rate on `amount` USDG: the fee, what is deposited, the rate and the exact amount at the
    ///         end of the term (settled at maturity; a later settlement adds the same rate for the extra time).
    function earnQuote(bytes32 pool, uint256 amount) external view returns (EarnQuote memory q) {
        (bytes32 market, uint8 side, uint32 term,) = pools.info(pool);
        require(side == 1, "not a supply-rate pool");
        q.pool = pool;
        q.term = term;
        q.amount = amount;
        uint256 fee = pools.feeFor(pool, amount, term);
        (q.fixedRate, q.fee) = pools.quote(pool, false, amount - fee);
        q.deposit = amount - q.fee;
        q.atEnd = q.deposit + Math.mulDiv(q.deposit, q.fixedRate * term, WAD * YEAR);
        (, q.todaySupplyApr,,,) = oracle.spot(market);
        (q.avgSupplyApr,,) = oracle.twar(market, 1);
    }

    /// @notice A lock seen with the loan it covers.
    function lockOf(uint256 id) external view returns (LockView memory v) {
        ImperionSwaps.Position memory p = swaps.position(id);
        v.id = id;
        v.holder = swaps.ownerOf(id);
        v.loanOwner = p.loanOwner;
        v.market = p.market;
        v.notional = p.notional;
        v.lockedRate = p.rate;
        if (p.loanOwner != address(0)) v.debt = oracle.debtOf(p.market, p.loanOwner);
        (v.borrowApr,,,,) = oracle.spot(p.market);
        v.covered = v.debt == 0 ? 0 : Math.min(WAD, Math.mulDiv(p.notional, WAD, v.debt));
        v.result = swaps.result(id);
        v.equity = swaps.equity(id);
        v.maintenance = swaps.maintenance(id);
        v.maturity = p.maturity;
        v.autoRoll = p.autoRoll;
        v.rollLimit = p.rollLimit;
    }
}
