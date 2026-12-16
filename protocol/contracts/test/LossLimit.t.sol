// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";

/// @notice Every swap has a loss limit (its margin when none is given); once its loss at the market reaches it, anyone
///         closes it for a small tip and the owner keeps what is left.
contract LossLimitTest is System {
    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
    }

    function _openWithLimit(uint256 limit) internal returns (uint256 id) {
        ImperionSwaps.OpenParams memory o = _params(borrowPool, false, 100_000e6, 3_000e6, bob);
        o.lossLimit = limit;
        vm.prank(bob);
        id = swaps.open(o);
    }

    function test_everySwapHasOne() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_500e6);
        assertEq(swaps.position(id).lossLimit, 2_500e6, "the margin posted when none is given");
        vm.prank(alice);
        vm.expectRevert(ImperionSwaps.BadParams.selector);
        swaps.setSettings(id, false, 0, 0);
    }

    function test_stopClosesAtTheLimitForATip() public {
        uint256 id = _openWithLimit(500e6);
        vm.expectPartialRevert(ImperionSwaps.LossLimitNotReached.selector);
        swaps.stop(id);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 3);
        _wait(3 hours);
        (int256 res, int256 rem, uint256 fee,) = swaps.closeValue(id);
        int256 loss = -(res + rem - int256(fee));
        assertGe(loss, 500e6);
        uint256 k0 = usdg.balanceOf(keeper);
        vm.prank(keeper);
        swaps.stop(id);
        assertEq(usdg.balanceOf(keeper) - k0, 1e6, "the tip");
        assertEq(int256(swaps.owed(bob)), 3_000e6 - loss - 1e6, "the owner keeps the rest");
    }

    function test_theOwnerMovesTheLimit() public {
        uint256 id = _openWithLimit(500e6);
        vm.prank(bob);
        swaps.setSettings(id, false, 0, 2_000e6);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 3);
        _wait(3 hours);
        vm.expectPartialRevert(ImperionSwaps.LossLimitNotReached.selector);
        swaps.stop(id);
    }
}
