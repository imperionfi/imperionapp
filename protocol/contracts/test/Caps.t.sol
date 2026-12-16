// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionCaps} from "../src/ImperionCaps.sol";
import {RatePools} from "../src/RatePools.sol";
import {ImperionAuth} from "../src/governance/ImperionAuth.sol";
import {CapMath} from "../src/libraries/CapMath.sol";

/// @notice Rate caps: pay once, never pay above your number for the term.
contract CapsTest is System {
    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
    }

    function _buy(uint256 notional, uint256 strike) internal returns (uint256 id) {
        vm.prank(alice);
        id = caps.buy(borrowPool, notional, strike, type(uint256).max, alice, block.timestamp);
    }

    function test_quoteIsTheCallSpreadAroundThePoolsRate() public view {
        ImperionCaps.Quote memory q = caps.quote(borrowPool, 1_000_000e6, 0.06e18);
        (uint256 m,) = pools.mid(borrowPool);
        assertEq(q.forward, m);
        assertEq(q.vol, 0.1e18);
        assertEq(q.premiumRate, CapMath.rate(m, 0.06e18, 0.25e18, 0.1e18, 30 days));
        assertEq(q.premium, (1_000_000e6 * q.premiumRate * 30 days + 1e18 * 365 days - 1) / (1e18 * 365 days));
        assertEq(q.maxPayout, (1_000_000e6 * uint256(0.25e18) * 30 days + 1e18 * 365 days - 1) / (1e18 * 365 days));
        assertGt(q.premium, 0);
        assertLt(q.premium, q.maxPayout / 10);
    }

    function test_payOnceAndTheMaximumIsSetAside() public {
        ImperionCaps.Quote memory q = caps.quote(borrowPool, 1_000_000e6, 0.06e18);
        uint256 before = usdg.balanceOf(alice);
        uint256 id = _buy(1_000_000e6, 0.06e18);
        assertEq(before - usdg.balanceOf(alice), q.premium + q.fee);
        assertEq(pools.pool(borrowPool).capReserve, q.maxPayout);
        assertEq(caps.positions().ownerOf(id), alice);
        assertEq(caps.cap(id).startIndex, oracle.index(mid, 0));
        vm.prank(alice);
        vm.expectPartialRevert(ImperionCaps.Premium.selector);
        caps.buy(borrowPool, 1_000_000e6, 0.06e18, q.premium, alice, block.timestamp);
    }

    function test_neverPayAboveYourNumber() public {
        uint256 id = _buy(1_000_000e6, 0.06e18);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 3); // Morpho charges 15% for the term
        _wait(30 days);
        (uint256 payout, uint256 growth) = caps.payoutNow(id);
        // Morpho charged about 15% for 30 days; the cap returns all above 6%: the borrower paid 6%
        uint256 atStrike = 1_000_000e6 * uint256(0.06e18) * 30 days / 1e18 / 365 days;
        assertApproxEqAbs(growth - payout, atStrike, 2);
        vm.prank(keeper);
        caps.settle(id);
        assertEq(caps.owed(alice), payout);
        assertEq(pools.pool(borrowPool).capReserve, 0);
        vm.prank(alice);
        caps.claim(alice);
    }

    function test_nothingBackWhenTheRateStaysUnder() public {
        uint256 id = _buy(1_000_000e6, 0.06e18);
        _wait(30 days);
        (uint256 payout,) = caps.payoutNow(id);
        assertEq(payout, 0);
        int256 v0 = pools.value(borrowPool);
        caps.settle(id);
        assertEq(caps.owed(alice), 0);
        assertGe(pools.value(borrowPool), v0, "the premium is the pool's once the term is over");
    }

    function test_atMostTheBandAboveTheStrike() public {
        uint256 id = _buy(1_000_000e6, 0.06e18);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 100); // 500%
        _wait(30 days);
        (uint256 payout,) = caps.payoutNow(id);
        assertApproxEqAbs(payout, caps.cap(id).reserve, 1, "the band, never past the reserve");
        assertLe(payout, caps.cap(id).reserve);
    }

    function test_settlesOnlyAfterTheTerm() public {
        uint256 id = _buy(100_000e6, 0.06e18);
        vm.expectRevert(ImperionCaps.NotEnded.selector);
        caps.settle(id);
    }

    function test_premiumIsEarnedOverTheTerm() public {
        ImperionCaps.Quote memory q = caps.quote(borrowPool, 1_000_000e6, 0.03e18);
        int256 v0 = pools.value(borrowPool);
        _buy(1_000_000e6, 0.03e18);
        assertApproxEqAbs(pools.value(borrowPool) - v0, int256(q.fee), 3, "at once only the fee counts");
        _wait(15 days);
        int256 v1 = pools.value(borrowPool);
        assertApproxEqRel(v1 - v0 - int256(q.fee), int256(q.premium / 2), 0.01e18, "half the premium after half the term");
    }

    function test_notWhileTheMarketIsHaltedAndOnlyBorrowPools() public {
        vm.expectRevert(ImperionCaps.NotBorrowPool.selector);
        caps.quote(supplyPool, 1e6, 0.06e18);
        vm.prank(guardian);
        oracle.setHalted(mid, true);
        vm.expectRevert(abi.encodeWithSelector(ImperionCaps.MarketNotOk.selector, uint8(2)));
        caps.quote(borrowPool, 1e6, 0.06e18);
    }

    function test_volBounds() public {
        vm.startPrank(owner);
        vm.expectRevert(ImperionCaps.BadParams.selector);
        caps.setVol(borrowPool, 0.001e18);
        caps.setVol(borrowPool, 0.3e18);
        vm.stopPrank();
        assertEq(caps.volOf(borrowPool), 0.3e18);
        vm.expectRevert(ImperionAuth.NotOwner.selector);
        caps.setVol(borrowPool, 0.3e18);
    }

    function test_capsNeedFreeLiquidity() public {
        // a cap's maximum payout must fit in what the pool has free
        vm.prank(alice);
        vm.expectPartialRevert(RatePools.NotFree.selector);
        caps.buy(borrowPool, 100_000_000e6, 0.06e18, type(uint256).max, alice, block.timestamp);
    }
}
