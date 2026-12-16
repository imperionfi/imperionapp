// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Deployed} from "./Deployed.sol";
import {RH} from "../../script/Addresses.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {ImperionLens} from "../../src/ImperionLens.sol";

/// @notice Lock your rate for a real borrower of Morpho's USDe market: read the loan, quote a lock sized to it, open it
///         linked to the loan, and see both as one.
contract LockForkTest is Deployed {
    // a wallet with a real loan of a few million USDG on the USDe market (found from Morpho's Borrow events)
    address constant BORROWER = 0x8986F93988D415ABFb7B9bb700ccd3580C2F5298;

    function test_lockARealLoan() public {
        if (!_deploy()) return;
        vm.prank(owner);
        pools.setOiCap(5000);
        ImperionLens lens = new ImperionLens(swaps);
        ImperionLens.Loan memory l = lens.loan(RH.MKT_USDE, BORROWER);
        assertGt(l.debt, 1_000_000e6, "a real loan of over a million USDG");
        assertEq(l.debt, oracle.debtOf(RH.MKT_USDE, BORROWER));
        ImperionLens.LockQuote memory q = lens.lockQuote(borrowPool, BORROWER, 0);
        assertEq(q.notional, l.debt);
        assertGt(q.lockedRate, q.avgApr);
        assertLt(q.lockedRate, q.avgApr + 0.03e18);
        deal(RH.USDG, BORROWER, q.initialMargin + q.fee + 5_000e6);
        ImperionSwaps.OpenParams memory o;
        o.pool = borrowPool;
        o.payFixed = true;
        o.notional = q.notional;
        o.margin = q.initialMargin + 4_000e6; // enough to renew after paying the next fee
        o.limitRate = q.lockedRate;
        o.linkLoan = true;
        o.autoRoll = true;
        o.recipient = BORROWER;
        o.deadline = block.timestamp;
        vm.startPrank(BORROWER);
        usdg.approve(address(swaps), type(uint256).max);
        uint256 id = swaps.open(o);
        vm.stopPrank();
        _wait(30 days);
        ImperionLens.LockView memory v = lens.lockOf(id);
        assertEq(v.loanOwner, BORROWER);
        assertGt(v.covered, 0.99e18);
        uint256 next = swaps.settle(id);
        assertGt(next, 0, "renewed for the next term");
        assertEq(swaps.position(next).notional, oracle.debtOf(RH.MKT_USDE, BORROWER), "sized to the loan as it is now");
    }
}
