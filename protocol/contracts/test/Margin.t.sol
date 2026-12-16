// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";

interface ImperionPositionsLike {
    function setApprovalForAll(address, bool) external;
}

/// @notice USDG margin: initial margin to open, maintenance to stay, and a result that accrues every block.
contract MarginTest is System {
    function setUp() public {
        _setupSystem();
    }

    function test_initialMarginIsABandOverTheTermPlusAFloor() public view {
        // 10% a year over 30 days plus 0.2%, on 100,000: 821.92 + 200
        uint256 im = swaps.initialMargin(100_000e6, 30 days);
        assertEq(im, 821_917809 + 200e6);
    }

    function test_openNeedsInitialMargin() public {
        uint256 im = swaps.initialMargin(100_000e6, 30 days);
        ImperionSwaps.OpenParams memory o = _params(borrowPool, true, 100_000e6, im - 1, alice);
        vm.prank(alice);
        vm.expectPartialRevert(ImperionSwaps.BelowInitialMargin.selector);
        swaps.open(o);
        o.margin = im;
        vm.prank(alice);
        swaps.open(o);
    }

    function test_maintenanceShrinksAsTheTermRunsDown() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        uint256 m0 = swaps.maintenance(id);
        _wait(15 days);
        uint256 m1 = swaps.maintenance(id);
        _wait(15 days);
        uint256 m2 = swaps.maintenance(id);
        assertGt(m0, m1);
        assertGt(m1, m2);
        assertEq(m2, 100e6, "the floor alone at maturity");
    }

    function test_anyoneAddsOnlyTheOwnerOrApprovedWithdraws() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        vm.prank(bob);
        swaps.addMargin(id, address(usdg), 500e6);
        assertEq(swaps.position(id).margin, 2_500e6);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ImperionSwaps.NotOwnerOf.selector, id));
        swaps.withdrawMargin(id, address(usdg), 100e6, bob);
        ImperionPositionsLike tok = ImperionPositionsLike(address(swaps.positions()));
        vm.prank(alice);
        tok.setApprovalForAll(bob, true);
        vm.prank(bob);
        swaps.withdrawMargin(id, address(usdg), 100e6, bob);
        assertEq(swaps.position(id).margin, 2_400e6);
    }

    function test_withdrawKeepsInitialMarginForTheTimeLeft() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        vm.prank(alice);
        vm.expectPartialRevert(ImperionSwaps.BelowInitialMargin.selector);
        swaps.withdrawMargin(id, address(usdg), 1_500e6, alice);
        _wait(29 days); // less time left, less needed
        vm.prank(alice);
        swaps.withdrawMargin(id, address(usdg), 1_500e6, alice);
    }

    function test_equityFollowsTheRateBothWays() public {
        uint256 payer = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        uint256 receiver = _open(bob, borrowPool, false, 100_000e6, 2_000e6);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 4); // 20% a year
        _wait(10 days);
        assertGt(swaps.equity(payer), 2_000e6);
        assertLt(swaps.equity(receiver), 2_000e6);
        // so far the receiver paid about (20% - 5%) * 10/365 * 100,000 = 411
        assertApproxEqRel(-swaps.result(receiver), 411e6, 0.03e18);
        // and at the market the 20 days left at about 20% cost about as much again
        (, int256 rem,,) = swaps.closeValue(receiver);
        assertApproxEqRel(-rem, 822e6, 0.05e18);
        assertLt(swaps.equity(receiver), int256(2_000e6) + swaps.result(receiver) + rem + 1);
    }

    function test_healthDropsBelowMaintenanceWhenTheRateRunsAway() public {
        uint256 receiver = _open(bob, borrowPool, false, 100_000e6, 1_100e6);
        assertTrue(swaps.healthy(receiver));
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 8); // 40% a year
        _wait(8 days);
        assertFalse(swaps.healthy(receiver));
    }

    function testFuzz_resultMovesEveryBlock(uint16 secs) public {
        uint256 id = _open(alice, borrowPool, false, 1_000_000e6, 20_000e6);
        int256 a = swaps.result(id);
        _wait(bound(secs, 60, 3600));
        int256 b = swaps.result(id);
        assertTrue(a != b, "accrues without any call");
    }
}
