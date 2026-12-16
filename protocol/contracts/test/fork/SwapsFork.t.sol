// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Deployed} from "./Deployed.sol";
import {RH} from "../../script/Addresses.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {MorphoMath} from "../../src/libraries/MorphoMath.sol";
import {SwapMath} from "../../src/libraries/SwapMath.sol";
import {IMorpho, MarketParams, Market} from "../../src/interfaces/IMorpho.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice The swap engine against the real Morpho markets on a copy of Robinhood Chain.
contract SwapsForkTest is Deployed {
    function test_aSwapSettlesOnMorphosRealIndex() public {
        if (!_deploy()) return;
        (uint256 avg,, bool ready) = oracle.twar(RH.MKT_USDE, 0);
        assertTrue(ready);
        assertGt(avg, 0.005e18);
        assertLt(avg, 0.5e18);
        uint256 id = _open(alice, borrowPool, true, 200_000e6, 5_000e6);
        ImperionSwaps.Position memory p = swaps.position(id);
        // the opening index is Morpho's own share price after it accrues
        MarketParams memory mp = morpho.idToMarketParams(RH.MKT_USDE);
        morpho.accrueInterest(mp);
        assertEq(p.openIndex, MorphoMath.borrowIndex(morpho.market(RH.MKT_USDE)));
        _wait(30 days);
        morpho.accrueInterest(mp); // Morpho's own accrual, to compare with
        uint256 i1 = MorphoMath.borrowIndex(morpho.market(RH.MKT_USDE));
        int256 expected = int256(SwapMath.floating(200_000e6, p.openIndex, i1, false))
            - int256(SwapMath.fixedLeg(200_000e6, p.rate, 30 days, true));
        assertEq(swaps.result(id), expected);
        swaps.settle(id);
        assertEq(int256(swaps.owed(alice)), 5_000e6 + expected);
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice);
        swaps.claim(alice);
        assertEq(int256(usdg.balanceOf(alice) - before), 5_000e6 + expected);
    }

    function test_bothDirectionsAndTheOpenInterestCap() public {
        if (!_deploy()) return;
        // the NVDA market lends about 216,000 USDG: 10% of it is the cap (checked first: Morpho's NVDA price oracle
        // refuses stale prices, so far in a warped future the breaker would rightly call that market paused)
        uint256 cap = pools.marketCap(RH.MKT_NVDA, 0);
        assertLt(cap, 100_000e6);
        vm.expectRevert();
        this.openExt(alice, nvdaPool, true, cap + 1_000e6);
        this.openExt(alice, nvdaPool, true, cap / 2);
        uint256 a = _open(alice, borrowPool, true, 300_000e6, 8_000e6);
        uint256 b = _open(bob, borrowPool, false, 250_000e6, 8_000e6);
        _wait(10 days);
        int256 sum = swaps.result(a) + swaps.result(b);
        assertLe(pools.openResult(borrowPool) + sum, 0, "the pool never counts more than it will be paid");
        assertGe(pools.openResult(borrowPool) + sum, -16);
        assertEq(oracle.status(RH.MKT_NVDA), 5, "ten days on, the NVDA market's own price oracle is stale: no new risk");
    }

    function openExt(address who, bytes32 pool, bool pay, uint256 n) external {
        _open(who, pool, pay, n, n / 10);
    }

    function test_realNvdaStockAsMargin() public {
        if (!_deploy()) return;
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 1_100e6);
        deal(RH.NVDA, alice, 10e18);
        vm.startPrank(alice);
        IERC20(RH.NVDA).approve(address(swaps), 10e18);
        swaps.addMargin(id, RH.NVDA, 10e18);
        vm.stopPrank();
        uint256 v = swaps.marginValue(id);
        assertGt(v, 1_100e6 + 10 * 50e6, "ten NVDA shares count for something real");
        assertEq(IERC20(RH.NVDA).balanceOf(address(swaps)), 10e18);
    }

    function test_liquidationOnARealRateJump() public {
        if (!_deploy()) return;
        uint256 id = _open(bob, borrowPool, false, 500_000e6, 5_500e6);
        // a large real borrow pushes the USDe market to full utilization: Morpho's rate model jumps
        MarketParams memory mp = morpho.idToMarketParams(RH.MKT_USDE);
        Market memory m = morpho.market(RH.MKT_USDE);
        address whale = makeAddr("whale");
        uint256 room = m.totalSupplyAssets - m.totalBorrowAssets;
        deal(mp.collateralToken, whale, room * 1e12 * 3);
        vm.startPrank(whale);
        IERC20(mp.collateralToken).approve(RH.MORPHO, type(uint256).max);
        (bool ok,) = RH.MORPHO.call(
            abi.encodeWithSignature(
                "supplyCollateral((address,address,address,address,uint256),uint256,address,bytes)", mp, room * 1e12 * 3, whale, ""
            )
        );
        assertTrue(ok, "collateral");
        (ok,) = RH.MORPHO.call(
            abi.encodeWithSignature(
                "borrow((address,address,address,address,uint256),uint256,uint256,address,address)", mp, room - 1, 0, whale, whale
            )
        );
        assertTrue(ok, "borrow");
        vm.stopPrank();
        (uint256 spotApr,,,,) = oracle.spot(RH.MKT_USDE);
        assertGt(spotApr, 0.1e18, "at full utilization the rate jumps");
        for (uint256 i; i < 12 && swaps.healthy(id); i++) {
            _wait(2 hours);
            oracle.poke(RH.MKT_USDE);
        }
        assertFalse(swaps.healthy(id), "the average catches up within a day and the receiver falls below maintenance");
        assertGt(swaps.equity(id), 0, "while its margin still covers it");
        swaps.startAuction(id);
        _wait(20 minutes);
        swaps.liquidate(id, 0);
        assertGt(swaps.owed(bob), 0, "the owner keeps what is left");
    }
}
