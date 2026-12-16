// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {SwapMath} from "../src/libraries/SwapMath.sol";

contract SwapMathTest is Test {
    function test_legs() public pure {
        // 1,000,000 USDG at 5% for a year: 50,000 fixed
        assertEq(SwapMath.fixedLeg(1_000_000e6, 0.05e18, 365 days, false), 50_000e6);
        // index from 1.00 to 1.06: 60,000 floating
        assertEq(SwapMath.floating(1_000_000e6, 1e18, 1.06e18, false), 60_000e6);
        assertEq(SwapMath.pnl(true, 1_000_000e6, 0.05e18, 1e18, 1.06e18, 365 days), 10_000e6);
        assertEq(SwapMath.pnl(false, 1_000_000e6, 0.05e18, 1e18, 1.06e18, 365 days), -10_000e6);
    }

    function test_floatingIsFlooredAtZero() public pure {
        assertEq(SwapMath.floating(1e12, 1e18, 1e18 - 5, false), 0);
    }

    function test_remainingValue() public pure {
        // payer at 5%, market at 7%, 73 days left on 1,000,000: +4,000
        assertEq(SwapMath.remainingValue(true, 1_000_000e6, 0.05e18, 0.07e18, 73 days), 4_000e6);
        assertEq(SwapMath.remainingValue(false, 1_000_000e6, 0.05e18, 0.07e18, 73 days), -4_000e6);
    }

    /// @dev The two sides of one swap never sum to more than zero: rounding always favours the pool.
    function testFuzz_sidesNeverPayOutMoreThanTheyTake(uint96 n, uint64 rate, uint64 grow, uint32 dt) public pure {
        uint256 i0 = 1e18;
        uint256 i1 = i0 + uint256(grow);
        int256 a = SwapMath.pnl(true, n, rate, i0, i1, dt);
        int256 b = SwapMath.pnl(false, n, rate, i0, i1, dt);
        assertLe(a + b, 0);
        assertGe(a + b, -2);
    }
}
