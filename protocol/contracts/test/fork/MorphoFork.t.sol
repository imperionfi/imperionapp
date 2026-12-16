// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ForkSetup} from "./ForkSetup.sol";
import {RH} from "../../script/Addresses.sol";
import {IMorpho, IIrm, IChainlinkFeed, IERC20Meta, MarketParams, Market} from "../../src/interfaces/IMorpho.sol";

interface IIrmMorpho {
    function MORPHO() external view returns (address);
}

/// @notice Every address Imperion relies on, checked against a copy of the live chain: Morpho answers as Morpho, its rate
///         model points back at it, USDG is USDG, the stock tokens and their feeds are what they claim, and the largest
///         USDG markets exist with USDG as their loan token and ids that are the hash of their parameters.
contract MorphoForkTest is ForkSetup {
    IMorpho morpho = IMorpho(RH.MORPHO);

    function test_addressesAreWhatTheyClaim() public {
        if (!_fork()) return;
        assertEq(block.chainid, RH.CHAIN_ID);
        assertGt(RH.MORPHO.code.length, 10_000, "morpho code");
        assertEq(IIrmMorpho(RH.ADAPTIVE_CURVE_IRM).MORPHO(), RH.MORPHO, "irm points at morpho");
        assertTrue(morpho.isIrmEnabled(RH.ADAPTIVE_CURVE_IRM), "irm enabled");
        assertEq(IERC20Meta(RH.USDG).symbol(), "USDG");
        assertEq(IERC20Meta(RH.USDG).decimals(), 6);
        assertEq(IERC20Meta(RH.NVDA).symbol(), "NVDA");
        assertEq(IERC20Meta(RH.TSLA).symbol(), "TSLA");
        assertEq(IERC20Meta(RH.SPY).symbol(), "SPY");
        assertEq(IChainlinkFeed(RH.FEED_NVDA_247).description(), "Robinhood NVDA (24/7)");
        assertEq(IChainlinkFeed(RH.FEED_TSLA_247).description(), "Robinhood TSLA (24/7)");
        assertEq(IChainlinkFeed(RH.FEED_SPY).description(), "RHSPY / USD");
        assertEq(IChainlinkFeed(RH.FEED_USDG_USD).description(), "USDG / USD");
    }

    function test_largestUsdgMarketsExist() public {
        if (!_fork()) return;
        bytes32[7] memory ids =
            [RH.MKT_USDE, RH.MKT_SYRUP_USDG, RH.MKT_MGLO, RH.MKT_MGLO_2, RH.MKT_SPUSDG, RH.MKT_NVDA, RH.MKT_SPY];
        uint256 total;
        for (uint256 i; i < ids.length; i++) {
            MarketParams memory p = morpho.idToMarketParams(ids[i]);
            assertEq(keccak256(abi.encode(p)), ids[i], "id is the hash of the parameters");
            assertEq(p.loanToken, RH.USDG, "lends USDG");
            assertEq(p.irm, RH.ADAPTIVE_CURVE_IRM, "adaptive curve rate model");
            Market memory m = morpho.market(ids[i]);
            assertGt(m.lastUpdate, 0, "created");
            assertGt(m.totalBorrowAssets, 0, "live");
            uint256 r = IIrm(p.irm).borrowRateView(p, m);
            assertGt(r, 0, "a borrow rate");
            assertLt(r, uint256(1e18) / 365 days * 10, "under 1000% a year");
            total += m.totalSupplyAssets;
        }
        assertGt(total, 100_000_000e6, "over a hundred million USDG supplied");
    }
}
