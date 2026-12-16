// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";
import {ImperionLens} from "../src/ImperionLens.sol";

/// @notice Lock your rate: read the wallet's Morpho loan, size the lock to it, quote it, see loan and lock as one, and
///         renew it sized to the loan or let it end.
contract LockTest is System {
    ImperionLens lens;
    address carol = makeAddr("carol");

    function setUp() public {
        _setupSystem();
        lens = new ImperionLens(swaps);
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
        _borrow(carol, 250_000e6); // carol's Morpho loan
        usdg.mint(carol, 1_000_000e6);
        vm.prank(carol);
        usdg.approve(address(swaps), type(uint256).max);
    }

    function test_readsTheWalletsLoan() public {
        _wait(10 days);
        ImperionLens.Loan memory l = lens.loan(mid, carol);
        assertGt(l.debt, 250_000e6, "with ten days of interest");
        assertApproxEqRel(l.debt, uint256(250_000e6) + uint256(250_000e6) * 50 / 36500, 0.001e18);
        assertEq(l.borrowApr, APR5 * YEAR);
        ImperionLens.Loan[] memory ls = lens.loans(carol);
        assertEq(ls.length, 1);
        assertEq(ls[0].debt, l.debt);
        assertEq(lens.loans(alice).length, 0);
    }

    function test_quoteSizesTheLockToTheLoan() public view {
        ImperionLens.LockQuote memory q = lens.lockQuote(borrowPool, carol, 0);
        assertEq(q.notional, q.debt);
        assertGe(q.debt, 250_000e6);
        (uint256 r, uint256 fee) = pools.quote(borrowPool, true, q.notional);
        assertEq(q.lockedRate, r);
        assertEq(q.fee, fee);
        assertEq(q.lockedCost, q.notional * r * 30 days / 1e18 / 365 days + fee);
        assertApproxEqRel(q.costAtToday, q.notional * 5 * 30 / 36500, 0.001e18);
        assertEq(q.initialMargin, swaps.initialMargin(q.notional, 30 days));
    }

    function _lock(uint256 notional, bool autoRoll) internal returns (uint256 id) {
        ImperionSwaps.OpenParams memory o = _params(borrowPool, true, notional, 5_000e6, carol);
        o.linkLoan = true;
        o.autoRoll = autoRoll;
        vm.prank(carol);
        id = swaps.open(o);
    }

    function test_aLockLinksOnlyToARealLoanAtMostItsSize() public {
        ImperionSwaps.OpenParams memory o = _params(borrowPool, true, 300_000e6, 8_000e6, carol);
        o.linkLoan = true;
        vm.prank(carol);
        vm.expectPartialRevert(ImperionSwaps.NoLoan.selector);
        swaps.open(o);
        o = _params(borrowPool, true, 100_000e6, 3_000e6, alice);
        o.linkLoan = true;
        vm.prank(alice);
        vm.expectPartialRevert(ImperionSwaps.NoLoan.selector);
        swaps.open(o);
        o = _params(borrowPool, false, 100_000e6, 3_000e6, carol);
        o.linkLoan = true;
        vm.prank(carol);
        vm.expectRevert(ImperionSwaps.NotBorrowPayer.selector);
        swaps.open(o);
    }

    function test_loanAndLockAsOne() public {
        uint256 id = _lock(250_000e6, false);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 2); // Morpho doubles to 10%
        _wait(15 days);
        ImperionLens.LockView memory v = lens.lockOf(id);
        assertEq(v.loanOwner, carol);
        assertEq(v.holder, carol);
        assertGt(v.result, 0, "the lock pays the difference");
        assertGt(v.covered, 0.99e18);
        // what the loan cost above the locked rate came back from the lock: the net is near the locked rate
        uint256 interest = v.debt - 250_000e6;
        int256 net = int256(interest) - v.result;
        int256 atLocked = int256(250_000e6 * v.lockedRate * 15 days / 1e18 / 365 days);
        assertApproxEqRel(net, atLocked, 0.02e18);
    }

    function test_renewalIsSizedToTheLoanAsItIs() public {
        uint256 id = _lock(250_000e6, true);
        _borrow(carol, 50_000e6); // the loan grows
        _wait(30 days);
        uint256 debt = swaps.oracle().debtOf(mid, carol);
        uint256 next = swaps.settle(id);
        assertGt(next, 0);
        assertEq(swaps.position(next).notional, debt);
        assertEq(swaps.position(next).loanOwner, carol);
    }

    function test_aRepaidLoanLetsTheLockEnd() public {
        uint256 id = _lock(250_000e6, true);
        uint256 shares = morpho.position(mid, carol).borrowShares;
        usdg.mint(address(this), 300_000e6);
        usdg.approve(address(morpho), type(uint256).max);
        morpho.repay(mp, shares, carol);
        _wait(30 days);
        assertEq(swaps.settle(id), 0);
        assertGt(swaps.owed(carol), 0);
    }

    function test_turnRenewalOnOrOff() public {
        uint256 id = _lock(250_000e6, false);
        vm.prank(carol);
        swaps.setSettings(id, true, 0.07e18, 5_000e6);
        assertTrue(lens.lockOf(id).autoRoll);
        assertEq(lens.lockOf(id).rollLimit, 0.07e18);
        vm.prank(carol);
        swaps.setSettings(id, false, 0, 5_000e6);
        _wait(30 days);
        assertEq(swaps.settle(id), 0, "let it end");
    }
}
