// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";

/// @notice Settlement from maturity by anyone, and the automatic roll into the next term.
contract SettleRollTest is System {
    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
    }

    function _openRolling(uint256 rollLimit) internal returns (uint256 id) {
        ImperionSwaps.OpenParams memory o = _params(borrowPool, true, 100_000e6, 3_000e6, alice);
        o.autoRoll = true;
        o.rollLimit = rollLimit;
        vm.prank(alice);
        id = swaps.open(o);
    }

    function test_bothLegsRunUntilSettlement() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        _wait(30 days);
        int256 atMaturity = swaps.result(id);
        _wait(2 days); // nobody settled for two days
        int256 later = swaps.result(id);
        assertTrue(later != atMaturity);
        swaps.settle(id);
        assertEq(int256(swaps.owed(alice)), 2_000e6 + later);
    }

    function test_rollOpensTheNextTermForTheHolder() public {
        uint256 id = _openRolling(0);
        vm.prank(alice);
        swaps.addMargin(id, address(stock), 3e18);
        _wait(30 days);
        int256 r = swaps.result(id);
        (uint256 q, uint256 fee) = pools.quote(borrowPool, true, 100_000e6);
        (uint256 avg,,) = oracle.twar(mid, 0);
        vm.prank(keeper);
        uint256 next = swaps.settle(id);
        assertGt(next, id);
        ImperionSwaps.Position memory p = swaps.position(next);
        assertEq(swaps.ownerOf(next), alice);
        // quoted once the old swap left the pool: between the average and the quote with it still in
        assertGt(p.rate, avg);
        assertLt(p.rate, q);
        assertEq(p.notional, 100_000e6);
        assertEq(int256(p.margin), 3_000e6 + r - int256(fee));
        assertTrue(p.autoRoll);
        assertEq(p.maturity, block.timestamp + 30 days);
        assertEq(swaps.collateral(next, address(stock)), 3e18, "stock margin moves with it");
        assertEq(swaps.collateral(id, address(stock)), 0);
        assertEq(swaps.owed(alice), 0);
        assertEq(swaps.ownerOf(id), address(0));
    }

    function test_noRollPastTheRollLimit() public {
        uint256 id = _openRolling(0.06e18);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 2); // 10%: the next term would cost more than 6%
        _wait(30 days);
        uint256 next = swaps.settle(id);
        assertEq(next, 0);
        assertGt(swaps.owed(alice), 3_000e6, "the payer gained and everything is credited");
    }

    function test_noRollWhileTheMarketIsHalted() public {
        uint256 id = _openRolling(0);
        _wait(30 days);
        vm.prank(guardian);
        oracle.setHalted(mid, true);
        assertEq(swaps.settle(id), 0);
        assertGt(swaps.owed(alice), 0);
    }

    function test_theHolderAtSettlementIsPaid() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        address tok = address(swaps.positions());
        vm.prank(alice);
        (bool ok,) = tok.call(abi.encodeWithSignature("transferFrom(address,address,uint256)", alice, bob, id));
        assertTrue(ok);
        _wait(30 days);
        swaps.settle(id);
        assertGt(swaps.owed(bob), 0);
        assertEq(swaps.owed(alice), 0);
    }

    function test_settleWithAShortfall() public {
        uint256 id = _open(bob, borrowPool, false, 100_000e6, 1_100e6);
        uint256 id2 = _open(bob, borrowPool, false, 100_000e6, 1_100e6);
        vm.prank(bob);
        swaps.addMargin(id2, address(stock), 1e18);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 20);
        _wait(30 days);
        swaps.settle(id); // nothing left to sell: the pool takes the margin and the rest is its loss
        assertEq(swaps.owed(bob), 0);
        vm.expectPartialRevert(ImperionSwaps.NeedsLiquidation.selector);
        swaps.settle(id2); // stock margin is sold by auction, never given away
    }

    function test_ownerClosesEarlyAtTheMarket() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 2);
        _wait(10 days);
        (int256 res, int256 rem, uint256 fee, uint256 ur) = swaps.closeValue(id);
        assertGt(rem, 0, "the payer locked 5% and the market now asks about 10%: the 20 days left are worth something");
        vm.prank(alice);
        vm.expectPartialRevert(ImperionSwaps.RateLimit.selector);
        swaps.close(id, ur + 1, alice);
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice);
        uint256 payout = swaps.close(id, ur, alice);
        assertEq(int256(payout), 2_000e6 + res + rem - int256(fee));
        assertEq(usdg.balanceOf(alice) - before, payout);
    }
}
