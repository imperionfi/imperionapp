// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionRateFeed} from "../src/ImperionRateFeed.sol";

/// @notice 7, 30 and 90 day terms make a curve; each term's expected rate is an on-chain feed.
contract RateCurveTest is System {
    bytes32 week;
    bytes32 quarter;

    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
        vm.startPrank(owner);
        week = pools.createPool(mid, 0, 7 days, 0.03e18, 0.2e18, 0.002e18);
        quarter = pools.createPool(mid, 0, 90 days, 0.03e18, 0.2e18, 0.002e18);
        vm.stopPrank();
        _liquidity(week, 1_000_000e6);
        _liquidity(quarter, 1_000_000e6);
    }

    function test_eachTermIsItsOwnPool() public {
        assertEq(week, pools.poolId(mid, 0, 7 days));
        // the same value covers less imbalance the longer the term
        assertGt(pools.capacity(week), pools.capacity(borrowPool));
        assertGt(pools.capacity(borrowPool), pools.capacity(quarter));
        // payers locking for 90 days lift that term only
        _open(alice, quarter, true, 1_000_000e6, 40_000e6);
        (uint256 w,) = pools.mid(week);
        (uint256 m,) = pools.mid(borrowPool);
        (uint256 q,) = pools.mid(quarter);
        assertEq(w, m);
        assertGt(q, m, "the curve slopes up where demand to lock is");
    }

    function test_theExpectedRateIsAFeed() public {
        ImperionRateFeed feed = new ImperionRateFeed(pools, quarter, "Imperion mock market borrow 90 day expected rate");
        assertEq(feed.decimals(), 18);
        (uint80 id, int256 answer,, uint256 updatedAt, uint80 answeredIn) = feed.latestRoundData();
        (uint256 m,) = pools.mid(quarter);
        assertEq(uint256(answer), m);
        assertEq(updatedAt, block.timestamp);
        assertEq(id, answeredIn);
        _open(alice, quarter, true, 1_000_000e6, 40_000e6);
        assertGt(feed.latestAnswer(), answer);
        vm.expectRevert(ImperionRateFeed.NoHistory.selector);
        feed.getRoundData(1);
    }

    function test_aFeedRevertsWhenItHasNoPrice() public {
        vm.prank(guardian);
        oracle.setHalted(mid, true); // halted markets still have a mid; a pool with no liquidity does not
        vm.prank(owner);
        bytes32 empty = pools.createPool(mid, 1, 7 days, 0.03e18, 0.2e18, 0.002e18);
        ImperionRateFeed feed = new ImperionRateFeed(pools, empty, "empty");
        vm.expectRevert(ImperionRateFeed.NotReady.selector);
        feed.latestRoundData();
        vm.expectRevert();
        new ImperionRateFeed(pools, keccak256("no pool"), "none");
    }
}
