// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ForkSetup} from "./ForkSetup.sol";
import {RH} from "../../script/Addresses.sol";
import {RateOracle} from "../../src/RateOracle.sol";
import {MorphoMath} from "../../src/libraries/MorphoMath.sol";
import {IMorpho, MarketParams, Market} from "../../src/interfaces/IMorpho.sol";

/// @notice The oracle against the real Morpho markets: the index it computes without touching Morpho equals the index
///         Morpho stores after it accrues itself, now and after time passes.
contract RateOracleForkTest is ForkSetup {
    function test_indexEqualsMorphoAfterItsOwnAccrual() public {
        if (!_fork()) return;
        RateOracle o = new RateOracle(address(this), address(0), IMorpho(RH.MORPHO), RH.USDG);
        bytes32[4] memory ids = [RH.MKT_USDE, RH.MKT_SYRUP_USDG, RH.MKT_MGLO, RH.MKT_NVDA];
        for (uint256 i; i < ids.length; i++) o.list(ids[i]);
        vm.warp(block.timestamp + 3 days);
        for (uint256 i; i < ids.length; i++) {
            (uint256 b, uint256 s) = o.indices(ids[i]);
            (uint256 apr,,,,) = o.spot(ids[i]);
            MarketParams memory p = IMorpho(RH.MORPHO).idToMarketParams(ids[i]);
            IMorpho(RH.MORPHO).accrueInterest(p);
            Market memory m = IMorpho(RH.MORPHO).market(ids[i]);
            assertEq(b, MorphoMath.borrowIndex(m), "borrow index");
            assertEq(s, MorphoMath.supplyIndex(m), "supply index");
            assertGt(b, 1e18, "borrow index grew since the market began");
            assertGt(apr, 0);
            assertLt(apr, 2e18);
        }
    }
}
