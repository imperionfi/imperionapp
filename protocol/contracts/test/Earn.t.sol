// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";
import {ImperionLens} from "../src/ImperionLens.sol";
import {SwapMath} from "../src/libraries/SwapMath.sol";

/// @notice Earn a fixed rate: one USDG deposit goes into Morpho and its rate is locked in the same transaction; at the
///         end it holds exactly the deposit plus the fixed interest, whatever Morpho's rate did.
contract EarnTest is System {
    ImperionLens lens;

    function setUp() public {
        _setupSystem();
        lens = new ImperionLens(swaps);
    }

    function _earn(address who, uint256 amount, bool roll) internal returns (uint256 id) {
        ImperionSwaps.EarnParams memory e = ImperionSwaps.EarnParams(supplyPool, amount, 0, roll, 0, who, block.timestamp);
        vm.prank(who);
        id = swaps.openEarn(e);
    }

    function test_oneDepositIntoMorphoWithItsRateLocked() public {
        ImperionLens.EarnQuote memory q = lens.earnQuote(supplyPool, 100_000e6);
        uint256 id = _earn(alice, 100_000e6, false);
        ImperionSwaps.Position memory p = swaps.position(id);
        assertTrue(p.earn);
        assertFalse(p.payFixed);
        assertEq(p.notional, q.deposit);
        assertEq(p.rate, q.fixedRate);
        assertEq(morpho.position(mid, address(swaps)).supplyShares, p.earnShares);
        assertApproxEqAbs(swaps.marginValue(id), q.deposit, 1);
        (uint256 avg,,) = oracle.twar(mid, 1);
        assertLt(p.rate, avg, "a receiver of the fixed rate gets a little under the average");
    }

    function test_exactAmountAtTheEnd() public {
        ImperionLens.EarnQuote memory q = lens.earnQuote(supplyPool, 100_000e6);
        uint256 id = _earn(alice, 100_000e6, false);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 3); // Morpho's rate triples: the deposit earns more, the swap pays it away
        _wait(30 days);
        swaps.settle(id);
        assertApproxEqAbs(swaps.owed(alice), q.atEnd, 3, "the deposit plus exactly the fixed interest");
    }

    /// @dev Whatever Morpho's rate does over the term, the end amount is the fixed one.
    function testFuzz_exactWhateverTheRate(uint8 m1, uint8 m2, uint32 split, uint64 amount) public {
        uint256 a = bound(amount, 1_000e6, 400_000e6);
        ImperionLens.EarnQuote memory q = lens.earnQuote(supplyPool, a);
        uint256 id = _earn(alice, a, false);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * bound(m1, 0, 8));
        uint256 t1 = bound(split, 1, 30 days - 1);
        _wait(t1);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * bound(m2, 0, 8));
        _wait(30 days - t1);
        swaps.settle(id);
        assertApproxEqAbs(swaps.owed(alice), q.atEnd, 3);
    }

    function test_earlyExitAtTheMarketPrice() public {
        uint256 id = _earn(alice, 100_000e6, false);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 2); // rates rose: the locked rate is now below the market, the rest of the term costs
        _wait(10 days);
        (int256 res, int256 rem, uint256 fee, uint256 ur) = swaps.closeValue(id);
        assertLt(rem, 0);
        uint256 dep = swaps.marginValue(id);
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice);
        uint256 payout = swaps.close(id, ur, alice);
        assertApproxEqAbs(int256(payout), int256(dep) + res + rem - int256(fee), 2);
        assertEq(usdg.balanceOf(alice) - before, payout);
        assertEq(morpho.position(mid, address(swaps)).supplyShares, 0, "the deposit left Morpho");
    }

    function test_rollingReDepositsEverything() public {
        uint256 id = _earn(alice, 100_000e6, true);
        _wait(30 days);
        uint256 next = swaps.settle(id);
        assertGt(next, 0);
        ImperionSwaps.Position memory p = swaps.position(next);
        assertTrue(p.earn && p.autoRoll);
        assertGt(p.notional, 100_000e6 - 100e6, "the whole amount at the end, less the new fee");
        assertEq(p.margin, 0);
        assertEq(swaps.owed(alice), 0);
    }

    function test_onlySupplyPoolsEarn() public {
        ImperionSwaps.EarnParams memory e = ImperionSwaps.EarnParams(borrowPool, 1_000e6, 0, false, 0, alice, block.timestamp);
        vm.prank(alice);
        vm.expectRevert(ImperionSwaps.NotEarnPool.selector);
        swaps.openEarn(e);
    }

    function test_aMorphoLossIsNotCovered() public {
        uint256 id = _earn(alice, 100_000e6, false);
        ImperionLens.EarnQuote memory q = lens.earnQuote(supplyPool, 100_000e6);
        morpho.writeOff(mid, 1_000_000e6); // bad debt written off: lenders lose about 10%
        _wait(30 days);
        swaps.settle(id);
        assertLt(swaps.owed(alice), q.atEnd * 95 / 100, "a rate swap fixes the rate, not the credit of the market");
    }
}
