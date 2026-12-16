// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";
import {RatePools} from "../src/RatePools.sol";
import {SwapMath} from "../src/libraries/SwapMath.sol";

/// @notice A swap is fixed against Morpho's real rate: its floating leg is exactly the change of Morpho's index.
contract SwapsTest is System {
    function setUp() public {
        _setupSystem();
    }

    function test_openAtThePoolRateAndPayTheFee() public {
        (uint256 q, uint256 fee) = pools.quote(borrowPool, true, 100_000e6);
        uint256 before = usdg.balanceOf(alice);
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        ImperionSwaps.Position memory p = swaps.position(id);
        assertEq(p.rate, q);
        assertEq(p.notional, 100_000e6);
        assertEq(p.margin, 2_000e6);
        assertEq(p.maturity, block.timestamp + 30 days);
        assertEq(before - usdg.balanceOf(alice), 2_000e6 + fee);
        assertEq(fee, uint256(100_000e6) * 0.002e18 * 30 days / 1e18 / 365 days + 1);
        assertEq(swaps.ownerOf(id), alice);
        assertEq(p.openIndex, oracle.index(mid, 0));
        // the rate starts at the time-averaged rate and the payer pushes it up a little
        (uint256 avg,,) = oracle.twar(mid, 0);
        assertGt(q, avg);
        assertLt(q, avg + 0.001e18);
    }

    function test_resultIsTheChangeOfMorphosIndex() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        uint256 i0 = oracle.index(mid, 0);
        uint256 rate = swaps.position(id).rate;
        _wait(10 days);
        uint256 i1 = oracle.index(mid, 0);
        int256 expected = int256(SwapMath.floating(100_000e6, i0, i1, false)) - int256(SwapMath.fixedLeg(100_000e6, rate, 10 days, true));
        assertEq(swaps.result(id), expected);
        // Morpho charged about 5% a year: 10 days of it on 100,000 is about 137 USDG
        assertApproxEqRel(SwapMath.floating(100_000e6, i0, i1, false), 137e6, 0.01e18);
    }

    function test_paymentsAccrueEveryBlockWithNoKeeper() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        int256 last = swaps.result(id);
        irm.setRate(APR5 * 3); // Morpho's rate triples; nothing else is called
        morpho.accrueInterest(mp);
        for (uint256 i; i < 5; i++) {
            _wait(1 days);
            int256 r = swaps.result(id);
            assertGt(r, last, "the payer gains every day once Morpho charges more than the fixed rate");
            last = r;
        }
    }

    function test_refusesPastTheLimitRateOrDeadline() public {
        ImperionSwaps.OpenParams memory o = _params(borrowPool, true, 100_000e6, 2_000e6, alice);
        o.limitRate = 0.01e18;
        vm.prank(alice);
        vm.expectPartialRevert(ImperionSwaps.RateLimit.selector);
        swaps.open(o);
        o.limitRate = type(uint256).max;
        o.deadline = block.timestamp - 1;
        vm.prank(alice);
        vm.expectRevert(ImperionSwaps.Expired.selector);
        swaps.open(o);
    }

    function test_settleAtMaturityPaysTheResult() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        vm.expectRevert(ImperionSwaps.NotMatured.selector);
        swaps.settle(id);
        _wait(30 days);
        int256 r = swaps.result(id);
        vm.prank(keeper);
        swaps.settle(id);
        assertEq(int256(swaps.owed(alice)), 2_000e6 + r);
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice);
        swaps.claim(alice);
        assertEq(int256(usdg.balanceOf(alice) - before), 2_000e6 + r);
        assertEq(swaps.ownerOf(id), address(0), "the token is burned");
        assertEq(swaps.position(id).openedAt, 0, "and the position deleted");
    }
}
