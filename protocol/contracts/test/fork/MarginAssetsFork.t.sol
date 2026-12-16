// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ForkSetup} from "./ForkSetup.sol";
import {RH} from "../../script/Addresses.sol";
import {MarginAssets} from "../../src/MarginAssets.sol";

/// @notice The real NVDA, TSLA and SPY stock tokens listed on their real feeds, valued in USDG.
contract MarginAssetsForkTest is ForkSetup {
    function test_realStockTokensAreValued() public {
        if (!_fork()) return;
        MarginAssets m = new MarginAssets(address(this), address(0), RH.FEED_USDG_USD);
        m.list(RH.NVDA, RH.FEED_NVDA_247, 1 days, 3000, 5000);
        m.list(RH.TSLA, RH.FEED_TSLA_247, 1 days, 3000, 5000);
        m.list(RH.SPY, RH.FEED_SPY, 26 hours, 3000, 5000);
        address[3] memory ts = [RH.NVDA, RH.TSLA, RH.SPY];
        for (uint256 i; i < 3; i++) {
            (uint256 v,, bool ok) = m.price(ts[i], 1e18);
            assertTrue(ok);
            assertGt(v, 10e6, "one share is worth more than 10 USDG");
            assertLt(v, 5_000e6, "and less than 5,000");
            uint256 mv = m.marginValue(ts[i], 1e18);
            assertLe(mv, v * 7000 / 10_000 + 1);
            assertGe(mv, v * 5000 / 10_000);
        }
    }
}
