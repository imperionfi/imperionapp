// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {RatePools} from "../src/RatePools.sol";

/// @notice Open interest on a Morpho market is capped to a share of that market's real size, across every term.
contract OpenInterestTest is System {
    bytes32 weekPool;

    function setUp() public {
        _setupSystem();
        vm.startPrank(owner);
        pools.setOiCap(1000); // 10% of the market
        weekPool = pools.createPool(mid, 0, 7 days, 0.03e18, 0.2e18, 0.002e18);
        vm.stopPrank();
        _liquidity(weekPool, 1_000_000e6);
    }

    function test_capIsAShareOfWhatMorphoLends() public view {
        // the market lends 9,000,000 USDG (borrow side) out of 10,000,000 supplied, plus two hours of interest
        assertApproxEqRel(pools.marketCap(mid, 0), 900_000e6, 0.0001e18);
        assertApproxEqRel(pools.marketCap(mid, 1), 1_000_000e6, 0.0001e18);
    }

    function test_everyTermCountsTowardTheSameCap() public {
        _open(alice, borrowPool, true, 500_000e6, 20_000e6);
        _open(bob, weekPool, false, 350_000e6, 10_000e6);
        assertEq(pools.grossNotional(mid, 0), 850_000e6);
        vm.expectPartialRevert(RatePools.OverMarketCap.selector);
        this.openFor(alice, weekPool, true, 60_000e6);
        // both directions count: open interest is gross, not net
        _open(alice, weekPool, true, 50_000e6, 2_000e6);
    }

    function openFor(address who, bytes32 pool, bool pay, uint256 n) external {
        _open(who, pool, pay, n, n / 20);
    }

    function test_theCapFollowsTheMarketsSize() public {
        _open(alice, borrowPool, true, 900_000e6, 20_000e6);
        vm.expectPartialRevert(RatePools.OverMarketCap.selector);
        this.openFor(bob, borrowPool, false, 10_000e6);
        _lend(lender, 10_000_000e6);
        _borrow(borrower, 5_000_000e6);
        assertApproxEqRel(pools.marketCap(mid, 0), 1_400_000e6, 0.0001e18);
        _open(bob, borrowPool, false, 10_000e6, 1_000e6);
    }

    function test_endingASwapFreesItsShare() public {
        uint256 id = _open(alice, weekPool, true, 900_000e6, 20_000e6);
        _wait(7 days);
        swaps.settle(id);
        assertEq(pools.grossNotional(mid, 0), 0);
        _open(bob, weekPool, true, 900_000e6, 20_000e6);
    }
}
