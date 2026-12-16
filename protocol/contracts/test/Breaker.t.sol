// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {RateOracle} from "../src/RateOracle.sol";
import {RatePools} from "../src/RatePools.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";

/// @notice The circuit breaker: no new risk while a Morpho market is in effect paused, its rate jumps or it took a loss;
///         closing, settling, adding margin and liquidating always work.
contract BreakerTest is System {
    uint256 id;

    function setUp() public {
        _setupSystem();
        id = _open(alice, borrowPool, true, 100_000e6, 3_000e6);
    }

    function _status() internal view returns (uint8) {
        return oracle.status(mid);
    }

    function test_okWhenAllIsWell() public view {
        assertEq(_status(), 0);
    }

    function test_aRateJumpStopsNewRiskUntilTheAverageCatchesUp() public {
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 5); // 25%: twenty points above the average at once
        assertEq(_status(), 6);
        vm.expectRevert(abi.encodeWithSelector(RatePools.MarketNotOk.selector, uint8(6)));
        pools.quote(borrowPool, true, 1_000e6);
        // what is open can still close, and margin can still be added
        vm.prank(alice);
        swaps.addMargin(id, address(usdg), 100e6);
        (,,, uint256 ur) = swaps.closeValue(id);
        vm.prank(alice);
        swaps.close(id, ur, alice);
        _wait(6 hours);
        assertEq(_status(), 0, "once the average has followed, new risk is taken again");
    }

    function test_aMarketWhoseOracleFailsIsInEffectPaused() public {
        mOracle.set(0, true);
        assertEq(_status(), 5);
        mOracle.set(1e36, false);
        assertEq(_status(), 0);
    }

    function test_aRateModelThatFailsStopsNewRisk() public {
        _wait(60);
        irm.setBroken(true);
        assertEq(_status(), 3);
    }

    function test_aLossPausesTheMarketForADay() public {
        _wait(1 hours);
        oracle.poke(mid);
        morpho.writeOff(mid, 100_000e6);
        assertEq(_status(), 7, "seen at once");
        oracle.poke(mid); // the first poke after the loss records it
        assertGt(oracle.lossUntil(mid), block.timestamp);
        _wait(2 hours);
        oracle.poke(mid);
        assertEq(_status(), 7, "still paused a while after");
        _wait(1 days);
        assertEq(_status(), 0);
    }

    function test_liquidityCannotRunDuringTheBreaker() public {
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 6);
        uint256 shares = pools.sharesOf(borrowPool, address(this));
        vm.expectRevert(abi.encodeWithSelector(RatePools.MarketNotOk.selector, uint8(6)));
        pools.withdraw(borrowPool, shares / 100, address(this));
    }

    function test_maxJumpBounds() public {
        vm.startPrank(owner);
        vm.expectRevert(RateOracle.BadWindow.selector);
        oracle.setMaxJump(0.01e18);
        oracle.setMaxJump(0.3e18);
        vm.stopPrank();
        assertEq(oracle.maxJump(), 0.3e18);
    }

    function test_settlementAndLiquidationIgnoreTheBreaker() public {
        uint256 r = _open(bob, borrowPool, false, 100_000e6, 1_100e6);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 6);
        _wait(6 hours); // average follows, but a fresh jump keeps the breaker on
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 12);
        assertEq(_status(), 6);
        assertFalse(swaps.healthy(r));
        swaps.startAuction(r);
        _wait(10 minutes);
        swaps.liquidate(r, 0);
        _wait(30 days);
        swaps.settle(id);
    }
}
