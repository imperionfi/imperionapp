// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ForkSetup} from "./ForkSetup.sol";
import {RH} from "../../script/Addresses.sol";
import {RateOracle} from "../../src/RateOracle.sol";
import {RatePools} from "../../src/RatePools.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {MarginAssets} from "../../src/MarginAssets.sol";
import {IMorpho} from "../../src/interfaces/IMorpho.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Imperion deployed on a copy of Robinhood Chain against the real Morpho, the real USDG and the real feeds: the
///         USDe and NVDA markets listed, 30 day pools on both sides with liquidity, the average warmed up.
abstract contract Deployed is ForkSetup {
    RateOracle oracle;
    RatePools pools;
    ImperionSwaps swaps;
    MarginAssets margins;
    IERC20 usdg = IERC20(RH.USDG);
    IMorpho morpho = IMorpho(RH.MORPHO);
    bytes32 borrowPool;
    bytes32 supplyPool;
    bytes32 nvdaPool;
    uint256 clock;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function _deploy() internal returns (bool) {
        if (!_fork()) return false;
        clock = block.timestamp;
        oracle = new RateOracle(owner, owner, morpho, RH.USDG);
        margins = new MarginAssets(owner, owner, RH.FEED_USDG_USD);
        pools = new RatePools(owner, owner, usdg, oracle);
        swaps = new ImperionSwaps(owner, owner, usdg, oracle, pools, margins);
        vm.startPrank(owner);
        oracle.list(RH.MKT_USDE);
        oracle.list(RH.MKT_NVDA);
        margins.list(RH.NVDA, RH.FEED_NVDA_247, 1 days, 3000, 5000);
        pools.setDesks(address(swaps), address(0xCA95));
        pools.setVault(address(this), true);
        borrowPool = pools.createPool(RH.MKT_USDE, 0, 30 days, 0.03e18, 0.2e18, 0.002e18);
        supplyPool = pools.createPool(RH.MKT_USDE, 1, 30 days, 0.03e18, 0.2e18, 0.002e18);
        nvdaPool = pools.createPool(RH.MKT_NVDA, 0, 30 days, 0.03e18, 0.2e18, 0.002e18);
        vm.stopPrank();
        _wait(2 hours);
        oracle.poke(RH.MKT_USDE);
        oracle.poke(RH.MKT_NVDA);
        deal(RH.USDG, address(this), 3_000_000e6);
        usdg.approve(address(pools), type(uint256).max);
        pools.deposit(borrowPool, 1_000_000e6);
        pools.deposit(supplyPool, 1_000_000e6);
        pools.deposit(nvdaPool, 500_000e6);
        address[2] memory who = [alice, bob];
        for (uint256 i; i < 2; i++) {
            deal(RH.USDG, who[i], 1_000_000e6);
            vm.prank(who[i]);
            usdg.approve(address(swaps), type(uint256).max);
        }
        return true;
    }

    function _wait(uint256 dt) internal {
        clock += dt;
        vm.warp(clock);
        vm.roll(block.number + dt * 10);
    }

    function _open(address who, bytes32 pool, bool payFixed, uint256 notional, uint256 margin) internal returns (uint256) {
        ImperionSwaps.OpenParams memory o;
        o.pool = pool;
        o.payFixed = payFixed;
        o.notional = notional;
        o.margin = margin;
        o.limitRate = payFixed ? type(uint256).max : 0;
        o.recipient = who;
        o.deadline = block.timestamp;
        vm.prank(who);
        return swaps.open(o);
    }
}
