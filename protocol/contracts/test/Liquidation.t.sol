// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";

/// @notice Liquidation by auction: below maintenance anyone starts it, and over an hour the discount on stock margin
///         and the liquidator's bonus grow from zero, so a swap is liquidated at the smallest discount anyone accepts.
contract LiquidationTest is System {
    uint256 id;

    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
        // a receiver with thin USDG margin and some stock
        id = _open(bob, borrowPool, false, 100_000e6, 1_100e6);
    }

    function _runAway(uint256 mult, uint256 dt) internal {
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * mult);
        _wait(dt);
        stockFeed.set(100e8, block.timestamp);
    }

    function test_onlyBelowMaintenance() public {
        vm.expectRevert(ImperionSwaps.Healthy.selector);
        swaps.startAuction(id);
        _runAway(3, 6 hours);
        assertFalse(swaps.healthy(id));
        vm.prank(keeper);
        swaps.startAuction(id);
        assertEq(swaps.position(id).auctionAt, block.timestamp);
        vm.expectRevert(ImperionSwaps.InAuction.selector);
        swaps.startAuction(id);
        vm.prank(bob);
        vm.expectRevert(ImperionSwaps.InAuction.selector);
        swaps.withdrawMargin(id, address(usdg), 1, bob);
    }

    function test_addingMarginEndsTheAuction() public {
        _runAway(3, 6 hours);
        swaps.startAuction(id);
        vm.prank(bob);
        swaps.addMargin(id, address(usdg), 2_000e6);
        assertEq(swaps.position(id).auctionAt, 0);
    }

    function test_bonusGrowsOverTheAuction() public {
        _runAway(3, 6 hours); // Morpho triples to 15%: at the market the receiver at ~5% is under maintenance
        swaps.startAuction(id);
        _wait(30 minutes);
        assertEq(swaps.auctionProgress(id), 0.5e18);
        int256 eq = swaps.equity(id);
        (int256 res, int256 rem, uint256 fee,) = swaps.closeValue(id);
        uint256 before = usdg.balanceOf(keeper);
        vm.prank(keeper);
        uint256 bonus = swaps.liquidate(id, 0);
        // half of the 0.5% maximum on 100,000: 250 USDG, out of what was left
        uint256 left = uint256(int256(1_100e6) + res + rem - int256(fee));
        assertEq(bonus, left < 250e6 ? left : 250e6);
        assertEq(usdg.balanceOf(keeper) - before, bonus);
        assertEq(swaps.owed(bob), left - bonus);
        assertTrue(eq > 0);
        assertEq(swaps.ownerOf(id), address(0));
    }

    function test_stockMarginIsSoldAtTheDiscountReached() public {
        vm.prank(bob);
        swaps.addMargin(id, address(stock), 20e18); // 2,000 dollars, counts 1,400
        _runAway(8, 20 days);
        stockFeed.set(60e8, block.timestamp); // and the stock falls
        assertFalse(swaps.healthy(id));
        swaps.startAuction(id);
        _wait(1 hours); // the full auction: 5% discount
        stockFeed.set(60e8, block.timestamp);
        uint256 paid0 = usdg.balanceOf(keeper);
        vm.prank(keeper);
        vm.expectPartialRevert(ImperionSwaps.Slippage.selector);
        swaps.liquidate(id, 1);
        vm.prank(keeper);
        uint256 bonus = swaps.liquidate(id, type(uint256).max);
        assertEq(stock.balanceOf(keeper), 1_000_000e18 + 20e18);
        // 20 shares at 60 dollars less 5%: 1,140 USDG paid, the bonus came back
        assertEq(paid0 + bonus - usdg.balanceOf(keeper), 1_140e6);
    }

    function test_aShortfallIsThePools() public {
        _runAway(20, 25 days); // 100% a year against a ~5% receiver: far past the margin
        int256 eq = swaps.equity(id);
        assertLt(eq, 0);
        int256 lossSoFar = -swaps.result(id);
        swaps.startAuction(id);
        int256 v0 = pools.value(borrowPool);
        vm.prank(keeper);
        uint256 bonus = swaps.liquidate(id, 0);
        assertEq(bonus, 0);
        assertEq(swaps.owed(bob), 0);
        // the pool had counted the loss so far as owed to it and got only the margin: its value falls by the difference
        assertLt(pools.value(borrowPool), v0);
        assertApproxEqAbs(v0 - pools.value(borrowPool), lossSoFar - 1_100e6, 50e6);
    }

    function test_aTokenWithABrokenFeedGoesBackToTheOwner() public {
        vm.prank(bob);
        swaps.addMargin(id, address(stock), 5e18);
        _runAway(8, 12 days);
        stockFeed.setBroken(true);
        swaps.startAuction(id);
        vm.prank(keeper);
        swaps.liquidate(id, type(uint256).max);
        assertEq(swaps.owedToken(bob, address(stock)), 5e18);
    }

    function test_anUnsettledSwapCanBeAuctionedADayAfterMaturity() public {
        uint256 healthyOne = _open(alice, borrowPool, true, 100_000e6, 5_000e6);
        vm.prank(alice);
        swaps.addMargin(healthyOne, address(stock), 1e18);
        _wait(30 days);
        vm.expectRevert(ImperionSwaps.Healthy.selector);
        swaps.startAuction(healthyOne);
        _wait(1 days);
        swaps.startAuction(healthyOne);
        vm.expectPartialRevert(ImperionSwaps.NeedsLiquidation.selector);
        swaps.cancelAuction(healthyOne);
    }
}
