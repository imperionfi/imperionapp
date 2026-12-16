// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {CapMath} from "../src/libraries/CapMath.sol";

/// @notice The SDK and the contracts price caps identically (vectors written by packages/sdk/scripts/gen-vectors.mjs).
contract CapVectorsTest is Test {
    function _u(string memory json, string memory k) internal pure returns (uint256) {
        return vm.parseUint(vm.parseJsonString(json, k));
    }

    function test_sdkVectors() public view {
        string memory json = vm.readFile("test/vectors/caps.json");
        for (uint256 i; i < 48; i++) {
            string memory k = string.concat(".cases[", vm.toString(i), "]");
            uint256 r = CapMath.rate(
                _u(json, string.concat(k, ".forward")), _u(json, string.concat(k, ".strike")), 0.25e18,
                _u(json, string.concat(k, ".vol")), _u(json, string.concat(k, ".term"))
            );
            assertEq(r, _u(json, string.concat(k, ".rate")));
        }
        for (uint256 i; i < 6; i++) {
            string memory k = string.concat(".misc[", vm.toString(i), "]");
            int256 x = int256(_u(json, string.concat(k, ".x")));
            assertEq(uint256(CapMath.cdf(x)), _u(json, string.concat(k, ".cdf")));
            assertEq(uint256(CapMath.cdf(-x)), _u(json, string.concat(k, ".cdfNeg")));
            assertEq(uint256(CapMath.expNeg(x)), _u(json, string.concat(k, ".exp")));
        }
    }

    function test_distribution() public pure {
        assertApproxEqAbs(CapMath.cdf(1e18), 0.8413447e18, 1e11);
        assertApproxEqAbs(CapMath.cdf(-1.96e18), 0.0249979e18, 1e11);
        assertApproxEqAbs(CapMath.expNeg(2e18), 135335283236612691, 1e6);
    }

    function testFuzz_capIsBetweenZeroAndTheBand(uint64 f, uint64 k, uint64 vol, uint32 term) public pure {
        uint256 r = CapMath.rate(bound(f, 0, 2e18), bound(k, 0, 2e18), 0.25e18, bound(vol, 0.01e18, 3e18), bound(term, 1 days, 365 days));
        assertLe(r, 0.25e18 + 1e10);
    }

    function testFuzz_lowerStrikeIsWorthMore(uint64 f, uint64 k, uint64 vol) public pure {
        uint256 fw = bound(f, 0, 0.5e18);
        uint256 hi = bound(k, 0.001e18, 0.5e18);
        uint256 v = bound(vol, 0.01e18, 1e18);
        assertGe(CapMath.rate(fw, hi - 0.001e18, 0.25e18, v, 30 days) + 1e9, CapMath.rate(fw, hi, 0.25e18, v, 30 days));
    }
}
