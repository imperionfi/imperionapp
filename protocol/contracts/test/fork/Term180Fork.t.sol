// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Deployed} from "./Deployed.sol";
import {RH} from "../../script/Addresses.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {ImperionLens} from "../../src/ImperionLens.sol";

/// @notice The 180 day term on the real USDe market: a real loan locked for 180 days, and a real deposit earning a
///         fixed rate for 180 days that comes out of Morpho at exactly the fixed amount.
contract Term180ForkTest is Deployed {
    address constant BORROWER = 0x8986F93988D415ABFb7B9bb700ccd3580C2F5298;
    bytes32 longBorrow;
    bytes32 longSupply;

    function _long() internal returns (bool) {
        if (!_deploy()) return false;
        vm.startPrank(owner);
        longBorrow = pools.createPool(RH.MKT_USDE, 0, 180 days, 0.03e18, 0.2e18, 0.002e18);
        longSupply = pools.createPool(RH.MKT_USDE, 1, 180 days, 0.03e18, 0.2e18, 0.002e18);
        pools.setOiCap(5000);
        vm.stopPrank();
        deal(RH.USDG, address(this), 2_000_000e6);
        pools.deposit(longBorrow, 1_000_000e6);
        pools.deposit(longSupply, 1_000_000e6);
        return true;
    }

    function test_lockARealLoanFor180Days() public {
        if (!_long()) return;
        ImperionLens lens = new ImperionLens(swaps);
        ImperionLens.LockQuote memory q = lens.lockQuote(longBorrow, BORROWER, 0);
        assertEq(q.term, 180 days);
        assertEq(q.notional, oracle.debtOf(RH.MKT_USDE, BORROWER));
        assertEq(q.initialMargin, swaps.initialMargin(q.notional, 180 days));
        assertGt(q.lockedRate, q.avgApr);
        assertLt(q.lockedRate, q.avgApr + 0.03e18);
        deal(RH.USDG, BORROWER, q.initialMargin + q.fee + 50_000e6);
        ImperionSwaps.OpenParams memory o;
        o.pool = longBorrow;
        o.payFixed = true;
        o.notional = q.notional;
        o.margin = q.initialMargin + 40_000e6;
        o.limitRate = q.lockedRate;
        o.linkLoan = true;
        o.recipient = BORROWER;
        o.deadline = block.timestamp;
        vm.startPrank(BORROWER);
        usdg.approve(address(swaps), type(uint256).max);
        uint256 id = swaps.open(o);
        vm.stopPrank();
        assertEq(swaps.position(id).maturity, block.timestamp + 180 days);
        _wait(180 days);
        assertGt(lens.lockOf(id).covered, 0.9e18, "still covers the loan as it grew");
        swaps.settle(id);
        assertEq(swaps.ownerOf(id), address(0));
        assertGt(swaps.owed(BORROWER), 0);
    }

    function test_earnAFixedRateFor180DaysOnRealMorpho() public {
        if (!_long()) return;
        ImperionLens lens = new ImperionLens(swaps);
        ImperionLens.EarnQuote memory q = lens.earnQuote(longSupply, 250_000e6);
        assertEq(q.term, 180 days);
        assertGt(q.fixedRate, 0.005e18);
        vm.prank(alice);
        uint256 id = swaps.openEarn(ImperionSwaps.EarnParams(longSupply, 250_000e6, q.fixedRate, false, 0, alice, block.timestamp));
        _wait(180 days);
        swaps.settle(id);
        assertApproxEqAbs(swaps.owed(alice), q.atEnd, 3, "the exact fixed amount after 180 days on a real deposit");
        assertEq(morpho.position(RH.MKT_USDE, address(swaps)).supplyShares, 0, "and the deposit came out of Morpho");
    }
}
