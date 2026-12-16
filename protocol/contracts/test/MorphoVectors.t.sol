// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MorphoMath} from "../src/libraries/MorphoMath.sol";
import {Market, MarketParams} from "../src/interfaces/IMorpho.sol";

/// @notice The SDK and the contracts compute the same accrual and indices, case by case (vectors written by the SDK:
///         packages/sdk/scripts/gen-vectors.mjs).
contract MorphoVectorsTest is Test {
    struct Case {
        string borrowIndex;
        string dt;
        string fee;
        string lastUpdate;
        string rate;
        string supplyIndex;
        string tba;
        string totalBorrowAssets;
        string totalBorrowShares;
        string totalSupplyAssets;
        string totalSupplyShares;
        string tsa;
        string tss;
    }

    function _u(string memory s) internal pure returns (uint256) {
        return vm.parseUint(s);
    }

    function test_sdkVectors() public {
        string memory json = vm.readFile("test/vectors/morpho.json");
        for (uint256 i; i < 64; i++) {
            string memory k = string.concat(".cases[", vm.toString(i), "]");
            Market memory m = Market(
                uint128(_u(vm.parseJsonString(json, string.concat(k, ".totalSupplyAssets")))),
                uint128(_u(vm.parseJsonString(json, string.concat(k, ".totalSupplyShares")))),
                uint128(_u(vm.parseJsonString(json, string.concat(k, ".totalBorrowAssets")))),
                uint128(_u(vm.parseJsonString(json, string.concat(k, ".totalBorrowShares")))),
                uint128(_u(vm.parseJsonString(json, string.concat(k, ".lastUpdate")))),
                uint128(_u(vm.parseJsonString(json, string.concat(k, ".fee"))))
            );
            uint256 rate = _u(vm.parseJsonString(json, string.concat(k, ".rate")));
            vm.warp(m.lastUpdate + _u(vm.parseJsonString(json, string.concat(k, ".dt"))));
            MarketParams memory p;
            p.irm = address(1);
            Market memory e = MorphoMath.accrue(m, p, rate);
            assertEq(MorphoMath.borrowIndex(e), _u(vm.parseJsonString(json, string.concat(k, ".borrowIndex"))), "borrow index");
            assertEq(MorphoMath.supplyIndex(e), _u(vm.parseJsonString(json, string.concat(k, ".supplyIndex"))), "supply index");
            assertEq(e.totalSupplyShares, _u(vm.parseJsonString(json, string.concat(k, ".tss"))), "fee shares");
        }
    }
}
