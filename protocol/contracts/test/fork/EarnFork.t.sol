// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Deployed} from "./Deployed.sol";
import {RH} from "../../script/Addresses.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {ImperionLens} from "../../src/ImperionLens.sol";

/// @notice Earn a fixed rate on the real USDe market: the deposit really goes into Morpho, really comes out, and the
///         amount at the end is the fixed one.
contract EarnForkTest is Deployed {
    function test_earnAFixedRateOnRealMorpho() public {
        if (!_deploy()) return;
        ImperionLens lens = new ImperionLens(swaps);
        ImperionLens.EarnQuote memory q = lens.earnQuote(supplyPool, 250_000e6);
        assertGt(q.fixedRate, 0.005e18);
        ImperionSwaps.EarnParams memory e = ImperionSwaps.EarnParams(supplyPool, 250_000e6, q.fixedRate, false, 0, alice, block.timestamp);
        uint256 before = morpho.position(RH.MKT_USDE, address(swaps)).supplyShares;
        vm.prank(alice);
        uint256 id = swaps.openEarn(e);
        assertGt(morpho.position(RH.MKT_USDE, address(swaps)).supplyShares, before, "a real Morpho deposit");
        _wait(30 days);
        swaps.settle(id);
        assertApproxEqAbs(swaps.owed(alice), q.atEnd, 3, "the exact fixed amount, from a real deposit at a real rate");
        assertEq(morpho.position(RH.MKT_USDE, address(swaps)).supplyShares, 0, "and the deposit came out of Morpho");
    }

    function test_earlyExitOnRealMorpho() public {
        if (!_deploy()) return;
        ImperionSwaps.EarnParams memory e = ImperionSwaps.EarnParams(supplyPool, 100_000e6, 0, false, 0, bob, block.timestamp);
        vm.prank(bob);
        uint256 id = swaps.openEarn(e);
        _wait(5 days);
        (int256 res, int256 rem, uint256 fee, uint256 ur) = swaps.closeValue(id);
        uint256 dep = swaps.marginValue(id);
        vm.prank(bob);
        uint256 payout = swaps.close(id, ur, bob);
        assertApproxEqAbs(int256(payout), int256(dep) + res + rem - int256(fee), 2);
        assertGt(payout, 99_900e6);
    }
}
