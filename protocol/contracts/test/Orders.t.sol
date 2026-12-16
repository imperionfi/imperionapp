// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionOrders} from "../src/ImperionOrders.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";

/// @notice Limit orders: lock only when the rate hits your number, run by anyone (the keeper) for a tip.
contract OrdersTest is System {
    ImperionOrders orders;

    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
        orders = new ImperionOrders(swaps);
        vm.prank(alice);
        usdg.approve(address(orders), type(uint256).max);
        vm.prank(bob);
        usdg.approve(address(orders), type(uint256).max);
    }

    function _order(uint8 kind, bool pay, uint256 limit) internal view returns (ImperionOrders.Order memory o) {
        o.kind = kind;
        o.payFixed = pay;
        o.pool = kind == 1 ? supplyPool : borrowPool;
        o.notional = 100_000e6;
        o.margin = kind == 1 ? 0 : 3_000e6;
        o.maxFee = kind == 1 ? 0 : 100e6;
        o.limitRate = limit;
        o.tip = 2e6;
        o.expiry = uint40(block.timestamp + 30 days);
    }

    function test_runsOnlyOnceTheRateReachesTheLimit() public {
        (uint256 now_,) = pools.quote(borrowPool, true, 100_000e6);
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice);
        uint256 id = orders.place(_order(0, true, now_ - 0.005e18)); // lock only half a point lower
        assertEq(before - usdg.balanceOf(alice), 3_000e6 + 100e6 + 2e6, "margin, most fee and tip held");
        (bool ok,) = orders.ready(id);
        assertFalse(ok);
        vm.prank(keeper);
        vm.expectRevert();
        orders.execute(id);
        // Morpho's rate falls; within hours the average follows and the order can run
        morpho.accrueInterest(mp);
        irm.setRate(APR5 / 2);
        _wait(6 hours);
        (ok,) = orders.ready(id);
        assertTrue(ok);
        uint256 k0 = usdg.balanceOf(keeper);
        vm.prank(keeper);
        uint256 pos = orders.execute(id);
        assertEq(swaps.ownerOf(pos), alice, "the swap is the owner's");
        ImperionSwaps.Position memory p = swaps.position(pos);
        assertLe(p.rate, now_ - 0.005e18);
        assertEq(p.margin, 3_000e6);
        assertEq(usdg.balanceOf(keeper) - k0, 2e6, "the tip");
        // the unused part of the fee allowance came back
        assertGt(usdg.balanceOf(alice), before - 3_000e6 - 100e6 - 2e6);
    }

    function test_earnOrderRunsWhenTheRateIsHighEnough() public {
        (uint256 avg,,) = oracle.twar(mid, 1);
        vm.prank(bob);
        uint256 id = orders.place(_order(1, false, avg + 0.01e18));
        (bool ok,) = orders.ready(id);
        assertFalse(ok);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 2);
        _wait(6 hours);
        vm.prank(keeper);
        uint256 pos = orders.execute(id);
        ImperionSwaps.Position memory p = swaps.position(pos);
        assertTrue(p.earn);
        assertEq(swaps.ownerOf(pos), bob);
        assertGe(p.rate, avg + 0.01e18);
    }

    function test_cancelReturnsEverythingAndOnlyTheOwnerCan() public {
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice);
        uint256 id = orders.place(_order(0, true, 0.01e18));
        vm.prank(bob);
        vm.expectRevert(ImperionOrders.NotOwner.selector);
        orders.cancel(id);
        vm.prank(alice);
        orders.cancel(id);
        assertEq(usdg.balanceOf(alice), before);
        vm.expectRevert(ImperionOrders.NoOrder.selector);
        orders.execute(id);
    }

    function test_expiredOrdersDoNotRun() public {
        vm.prank(alice);
        uint256 id = orders.place(_order(0, true, 1e18));
        _wait(31 days);
        vm.expectRevert(ImperionOrders.Expired.selector);
        orders.execute(id);
        vm.prank(alice);
        orders.cancel(id); // and the owner still gets everything back
    }

    function test_aLockOrderLinksToTheOwnersLoan() public {
        _borrow(alice, 100_000e6);
        ImperionOrders.Order memory o = _order(0, true, 1e18);
        o.linkLoan = true;
        vm.prank(alice);
        uint256 id = orders.place(o);
        uint256 pos = orders.execute(id);
        assertEq(swaps.position(pos).loanOwner, alice);
    }
}
