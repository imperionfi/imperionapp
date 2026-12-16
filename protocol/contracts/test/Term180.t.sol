// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";
import {ImperionCaps} from "../src/ImperionCaps.sol";
import {ImperionLens} from "../src/ImperionLens.sol";
import {ImperionOrders} from "../src/ImperionOrders.sol";
import {ImperionRateFeed} from "../src/ImperionRateFeed.sol";
import {RatePools} from "../src/RatePools.sol";
import {CapMath} from "../src/libraries/CapMath.sol";

/// @notice The 180 day term, the longest Imperion runs: margin, the pool's capacity and fee, quotes, caps, the loss limit,
///         the auction, settlement and rolling, earn, orders and the rate feed at 180 days, beside the 30 day pool on
///         the same market.
contract Term180Test is System {
    uint32 constant T = 180 days;
    bytes32 longBorrow;
    bytes32 longSupply;
    ImperionLens lens;

    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
        vm.startPrank(owner);
        longBorrow = pools.createPool(mid, 0, T, 0.03e18, 0.2e18, 0.002e18);
        longSupply = pools.createPool(mid, 1, T, 0.03e18, 0.2e18, 0.002e18);
        vm.stopPrank();
        _liquidity(longBorrow, 1_000_000e6);
        _liquidity(longSupply, 1_000_000e6);
        lens = new ImperionLens(swaps);
    }

    function _avg() internal view returns (uint256 a) {
        (a,,) = oracle.twar(mid, 0);
    }

    function test_aPoolPerSideAt180Days() public view {
        assertEq(longBorrow, pools.poolId(mid, 0, 180 days));
        assertEq(longSupply, pools.poolId(mid, 1, 180 days));
        (bytes32 market, uint8 side, uint32 term, bool active) = pools.info(longBorrow);
        assertEq(market, mid);
        assertEq(side, 0);
        assertEq(term, 180 days);
        assertTrue(active);
        assertEq(pools.MAX_TERM(), 180 days);
    }

    function test_noTermLongerThan180Days() public {
        vm.startPrank(owner);
        vm.expectRevert(RatePools.BadParams.selector);
        pools.createPool(mid, 0, 181 days, 0.03e18, 0.2e18, 0.002e18);
        vm.expectRevert(RatePools.BadParams.selector);
        pools.createPool(mid, 0, 365 days, 0.03e18, 0.2e18, 0.002e18);
        // the other terms are all inside the bounds
        pools.createPool(mid, 0, 7 days, 0.03e18, 0.2e18, 0.002e18);
        pools.createPool(mid, 0, 90 days, 0.03e18, 0.2e18, 0.002e18);
        vm.stopPrank();
    }

    // ---------- margin ----------

    function test_initialMarginIsTheBandOver180DaysPlusTheFloor() public {
        // 10% a year over 180 days plus 0.2%, on 100,000: 4,931.51 + 200
        uint256 im = swaps.initialMargin(100_000e6, T);
        assertEq(im, 4_931_506850 + 200e6);
        ImperionSwaps.OpenParams memory o = _params(longBorrow, true, 100_000e6, im - 1, alice);
        vm.prank(alice);
        vm.expectPartialRevert(ImperionSwaps.BelowInitialMargin.selector);
        swaps.open(o);
        o.margin = im;
        vm.prank(alice);
        uint256 id = swaps.open(o);
        ImperionSwaps.Position memory p = swaps.position(id);
        assertEq(p.term, 180 days);
        assertEq(p.maturity, block.timestamp + 180 days);
    }

    function test_maintenanceRunsDownOver180Days() public {
        uint256 id = _open(alice, longBorrow, true, 100_000e6, 6_000e6);
        // 6% a year over 180 days plus 0.1%: 2,958.90 + 100
        assertEq(swaps.maintenance(id), 2_958_904110 + 100e6);
        _wait(90 days);
        uint256 m1 = swaps.maintenance(id);
        assertEq(m1, 1_479_452055 + 100e6);
        _wait(90 days);
        assertEq(swaps.maintenance(id), 100e6, "the floor alone at maturity");
    }

    /// @dev Margin is a band of rate move over the term, so in rate points a 180 day swap has the same room as a
    ///      30 day one: the cushion between opening and maintenance covers 4 points over the whole term, and
    ///      maintenance itself covers 6 more.
    function testFuzz_marginCoversTheSameRateMoveAtEveryTerm(uint64 n) public view {
        uint256 notional = bound(n, 1_000e6, 1_000_000e6);
        uint32[4] memory terms = [uint32(7 days), 30 days, 90 days, 180 days];
        for (uint256 i; i < 4; i++) {
            uint256 imBand = swaps.initialMargin(notional, terms[i]) - (notional * 0.002e18 + 1e18 - 1) / 1e18;
            // the band part is 10% a year over the term, to a unit
            assertApproxEqAbs(imBand, notional * 0.1e18 * terms[i] / 1e18 / 365 days, 1);
            assertGe(imBand * 365 days * 1e18 / (notional * terms[i]), 0.1e18 - 1e12);
        }
        assertGt(swaps.initialMargin(notional, 180 days), swaps.initialMargin(notional, 90 days));
    }

    // ---------- the pool ----------

    function test_capacityCoversTheStressMoveFor180Days() public view {
        // 1,000,000 USDG covering a 20% move for 180 days: 1,000,000 * 365 / (0.2 * 180) = 10.14 million
        assertApproxEqRel(pools.capacity(longBorrow), 10_138_888e6, 1e12);
        // a sixth of the 30 day pool's on the same liquidity
        assertApproxEqRel(pools.capacity(borrowPool), 6 * pools.capacity(longBorrow), 1e12);
    }

    function test_theSameTradeMovesThe180DayPriceSixTimesAsFar() public view {
        uint256 a = _avg();
        (uint256 r30,) = pools.quote(borrowPool, true, 500_000e6);
        (uint256 r180,) = pools.quote(longBorrow, true, 500_000e6);
        assertApproxEqRel(r180 - a, 6 * (r30 - a), 1e12);
        assertLe(r180, a + 0.03e18, "inside the band");
    }

    function test_feeIsTheYearlyRateOver180Days() public view {
        (, uint256 fee) = pools.quote(longBorrow, true, 100_000e6);
        // 0.2% a year over 180 days on 100,000: 98.630136..., rounded up
        assertEq(fee, 98_630137);
        assertEq(fee, pools.feeFor(longBorrow, 100_000e6, 180 days));
    }

    function test_lockQuoteAt180Days() public view {
        ImperionLens.LockQuote memory q = lens.lockQuote(longBorrow, address(0), 100_000e6);
        assertEq(q.term, 180 days);
        assertEq(q.initialMargin, swaps.initialMargin(100_000e6, 180 days));
        assertEq(q.lockedCost, 100_000e6 * q.lockedRate * 180 days / 1e18 / 365 days + q.fee);
        assertEq(q.costAtToday, 100_000e6 * q.todayApr * 180 days / 1e18 / 365 days);
        (uint256 r, uint256 fee) = pools.quote(longBorrow, true, 100_000e6);
        assertEq(q.lockedRate, r);
        assertEq(q.fee, fee);
    }

    // ---------- earn ----------

    function testFuzz_earnIsExactOver180Days(uint8 m1, uint8 m2, uint32 split, uint64 amount) public {
        uint256 a = bound(amount, 1_000e6, 400_000e6);
        ImperionLens.EarnQuote memory q = lens.earnQuote(longSupply, a);
        assertEq(q.term, 180 days);
        vm.prank(alice);
        uint256 id = swaps.openEarn(ImperionSwaps.EarnParams(longSupply, a, 0, false, 0, alice, block.timestamp));
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * bound(m1, 0, 8));
        uint256 t1 = bound(split, 1, T - 1);
        _wait(t1);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * bound(m2, 0, 8));
        _wait(T - t1);
        swaps.settle(id);
        assertApproxEqAbs(swaps.owed(alice), q.atEnd, 3, "the deposit plus exactly the fixed interest");
    }

    // ---------- caps ----------

    function test_capAt180Days() public {
        ImperionCaps.Quote memory q = caps.quote(longBorrow, 1_000_000e6, 0.06e18);
        (uint256 m,) = pools.mid(longBorrow);
        assertEq(q.term, 180 days);
        assertEq(q.forward, m);
        assertEq(q.premiumRate, CapMath.rate(m, 0.06e18, 0.25e18, 0.1e18, 180 days));
        assertEq(q.premium, (1_000_000e6 * q.premiumRate * 180 days + 1e18 * 365 days - 1) / (1e18 * 365 days));
        // 25 points for 180 days on 1,000,000: 123,287.67, six times the 30 day cap's
        assertEq(q.maxPayout, 123_287_671233);
        ImperionCaps.Quote memory q30 = caps.quote(borrowPool, 1_000_000e6, 0.06e18);
        assertApproxEqAbs(q.maxPayout, 6 * q30.maxPayout, 6);
        assertGt(q.premiumRate, q30.premiumRate, "a longer average is less certain, so the cap is dearer a year");

        vm.prank(alice);
        uint256 id = caps.buy(longBorrow, 1_000_000e6, 0.06e18, type(uint256).max, alice, block.timestamp);
        assertEq(pools.pool(longBorrow).capReserve, q.maxPayout);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 3); // Morpho charges 15% for the term
        _wait(T);
        (uint256 payout, uint256 growth) = caps.payoutNow(id);
        uint256 atStrike = 1_000_000e6 * uint256(0.06e18) * 180 days / 1e18 / 365 days;
        assertApproxEqAbs(growth - payout, atStrike, 2, "the borrower paid the strike for 180 days");
        assertLe(payout, q.maxPayout);
        vm.prank(keeper);
        caps.settle(id);
        assertEq(caps.owed(alice), payout);
        assertEq(pools.pool(longBorrow).capReserve, 0);
    }

    /// @dev At the money a cap is worth more the longer its term: the average it pays on is less certain.
    function testFuzz_capPremiumGrowsWithTheTermAtTheMoney(uint64 f, uint64 vol) public pure {
        uint256 fw = bound(f, 0, 0.5e18);
        uint256 v = bound(vol, 0.01e18, 3e18);
        uint256 r30 = CapMath.rate(fw, fw, 0.25e18, v, 30 days);
        uint256 r90 = CapMath.rate(fw, fw, 0.25e18, v, 90 days);
        uint256 r180 = CapMath.rate(fw, fw, 0.25e18, v, 180 days);
        assertGe(r90 + 1e9, r30);
        assertGe(r180 + 1e9, r90);
        assertLe(r180, 0.25e18 + 1e10, "never above the band");
    }

    // ---------- loss limit and liquidation ----------

    function test_lossLimitCountsTheWholeTermLeft() public {
        ImperionSwaps.OpenParams memory o = _params(longBorrow, false, 100_000e6, 6_000e6, bob);
        o.lossLimit = 1_000e6;
        vm.prank(bob);
        uint256 long_ = swaps.open(o);
        o.pool = borrowPool;
        vm.prank(bob);
        uint256 short_ = swaps.open(o);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 3);
        _wait(3 hours);
        (int256 r1, int256 m1, uint256 f1,) = swaps.closeValue(long_);
        (int256 r2, int256 m2, uint256 f2,) = swaps.closeValue(short_);
        int256 loss180 = -(r1 + m1 - int256(f1));
        int256 loss30 = -(r2 + m2 - int256(f2));
        // the same rate move costs about six times as much over 180 days left as over 30
        assertGt(loss180, 4 * loss30);
        vm.expectPartialRevert(ImperionSwaps.LossLimitNotReached.selector);
        swaps.stop(short_);
        uint256 k0 = usdg.balanceOf(keeper);
        vm.prank(keeper);
        swaps.stop(long_);
        assertEq(usdg.balanceOf(keeper) - k0, 1e6, "the tip");
        assertEq(int256(swaps.owed(bob)), 6_000e6 - loss180 - 1e6, "the owner keeps the rest");
    }

    function test_auctionAt180Days() public {
        uint256 id = _open(bob, longBorrow, false, 100_000e6, swaps.initialMargin(100_000e6, T));
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 3); // Morpho triples to 15%
        _wait(30 minutes);
        stockFeed.set(100e8, block.timestamp);
        // the average moves over hours, so half an hour in the margin still covers it: keepers have time
        assertTrue(swaps.healthy(id));
        vm.expectRevert(ImperionSwaps.Healthy.selector);
        swaps.startAuction(id);
        _wait(6 hours);
        assertFalse(swaps.healthy(id));
        vm.prank(keeper);
        swaps.startAuction(id);
        _wait(30 minutes);
        assertEq(swaps.auctionProgress(id), 0.5e18);
        (int256 res, int256 rem, uint256 fee,) = swaps.closeValue(id);
        int256 left = int256(swaps.position(id).margin) + res + rem - int256(fee);
        uint256 before = usdg.balanceOf(keeper);
        vm.prank(keeper);
        uint256 bonus = swaps.liquidate(id, 0);
        // half of the 0.5% maximum on 100,000: 250 USDG, out of what was left
        uint256 l = left > 0 ? uint256(left) : 0;
        assertEq(bonus, l < 250e6 ? l : 250e6);
        assertEq(usdg.balanceOf(keeper) - before, bonus);
        assertEq(swaps.owed(bob), l - bonus);
        assertEq(swaps.ownerOf(id), address(0));
        assertEq(pools.pool(longBorrow).recvNotional, 0, "the swap left the pool");
    }

    // ---------- settlement, rolling, orders, the feed ----------

    function test_settlesAfter180DaysAndRollsInto180More() public {
        ImperionSwaps.OpenParams memory o = _params(longBorrow, true, 100_000e6, 8_000e6, alice);
        o.autoRoll = true;
        vm.prank(alice);
        uint256 id = swaps.open(o);
        _wait(T - 1);
        vm.expectRevert(ImperionSwaps.NotMatured.selector);
        swaps.settle(id);
        _wait(1);
        vm.prank(keeper);
        uint256 next = swaps.settle(id);
        assertGt(next, id);
        ImperionSwaps.Position memory p = swaps.position(next);
        assertEq(p.term, 180 days);
        assertEq(p.pool, longBorrow);
        assertEq(p.maturity, block.timestamp + 180 days);
        assertEq(p.notional, 100_000e6);
        assertGe(p.margin, swaps.initialMargin(100_000e6, T));
        assertEq(swaps.ownerOf(next), alice);
    }

    function test_aLimitOrderOpensA180DaySwap() public {
        ImperionOrders orders = new ImperionOrders(swaps);
        vm.prank(alice);
        usdg.approve(address(orders), type(uint256).max);
        (uint256 now_,) = pools.quote(longBorrow, true, 100_000e6);
        ImperionOrders.Order memory o;
        o.pool = longBorrow;
        o.payFixed = true;
        o.notional = 100_000e6;
        o.margin = 6_000e6;
        o.maxFee = 200e6;
        o.limitRate = now_ + 0.001e18;
        o.tip = 2e6;
        o.expiry = uint40(block.timestamp + 30 days);
        vm.prank(alice);
        uint256 oid = orders.place(o);
        vm.prank(keeper);
        uint256 pos = orders.execute(oid);
        ImperionSwaps.Position memory p = swaps.position(pos);
        assertEq(p.term, 180 days);
        assertEq(p.maturity, block.timestamp + 180 days);
        assertEq(swaps.ownerOf(pos), alice);
    }

    function test_theRateFeedPublishesThe180DayMid() public {
        ImperionRateFeed feed = new ImperionRateFeed(pools, longBorrow, "Imperion expected rate, borrow 180 days");
        (, int256 answer,,,) = feed.latestRoundData();
        (uint256 m,) = pools.mid(longBorrow);
        assertEq(uint256(answer), m);
        _open(alice, longBorrow, true, 500_000e6, 30_000e6);
        (, int256 after_,,,) = feed.latestRoundData();
        assertGt(after_, answer, "payers lift the 180 day mid");
        (uint256 m30,) = pools.mid(borrowPool);
        assertEq(m30, _avg(), "and leave the 30 day pool's alone");
    }
}

/// @notice The open-interest cap (10% of the Morpho market) is one cap across every term, 180 days included.
contract Term180OpenInterestTest is System {
    bytes32 weekPool;
    bytes32 quarterPool;
    bytes32 longPool;

    function setUp() public {
        _setupSystem();
        vm.startPrank(owner);
        pools.setOiCap(1000);
        weekPool = pools.createPool(mid, 0, 7 days, 0.03e18, 0.2e18, 0.002e18);
        quarterPool = pools.createPool(mid, 0, 90 days, 0.03e18, 0.2e18, 0.002e18);
        longPool = pools.createPool(mid, 0, 180 days, 0.03e18, 0.2e18, 0.002e18);
        vm.stopPrank();
        _liquidity(weekPool, 1_000_000e6);
        _liquidity(quarterPool, 1_000_000e6);
        _liquidity(longPool, 1_000_000e6);
    }

    function openFor(address who, bytes32 pool, bool pay, uint256 n) external returns (uint256) {
        (,, uint32 term,) = pools.info(pool);
        return _open(who, pool, pay, n, swaps.initialMargin(n, term) + 1e6);
    }

    function test_everyTermCountsTowardTheSameCap() public {
        this.openFor(alice, borrowPool, true, 300_000e6);
        this.openFor(bob, longPool, false, 300_000e6);
        this.openFor(alice, weekPool, true, 200_000e6);
        this.openFor(bob, quarterPool, true, 90_000e6);
        assertEq(pools.grossNotional(mid, 0), 890_000e6);
        // the market lends about 9,000,000: the cap is about 900,000
        vm.expectPartialRevert(RatePools.OverMarketCap.selector);
        this.openFor(alice, longPool, true, 20_000e6);
        this.openFor(alice, longPool, true, 5_000e6);
        assertEq(pools.grossNotional(mid, 0), 895_000e6);
    }

    function test_settlingA180DaySwapFreesItsShare() public {
        uint256 id = this.openFor(alice, longPool, true, 890_000e6);
        vm.expectPartialRevert(RatePools.OverMarketCap.selector);
        this.openFor(bob, weekPool, true, 50_000e6);
        _wait(180 days);
        swaps.settle(id);
        assertEq(pools.grossNotional(mid, 0), 0);
        this.openFor(bob, weekPool, true, 50_000e6);
    }
}
