// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionTimelock} from "../src/governance/ImperionTimelock.sol";
import {ImperionAuth} from "../src/governance/ImperionAuth.sol";
import {RatePools} from "../src/RatePools.sol";

/// @notice Every rule change waits 48 hours in the timelock, and no queued call can step outside the bounds in code.
contract TimelockTest is System {
    ImperionTimelock tl;
    address admin = makeAddr("admin");

    function setUp() public {
        _setupSystem();
        tl = new ImperionTimelock(admin, 48 hours);
        // hand every contract to the timelock in two steps
        address[6] memory cs = [address(oracle), address(pools), address(swaps), address(margins), address(caps), address(0)];
        for (uint256 i; i < 5; i++) {
            vm.prank(owner);
            ImperionAuth(cs[i]).transferOwnership(address(tl));
        }
        address[] memory list = new address[](5);
        for (uint256 i; i < 5; i++) list[i] = cs[i];
        vm.prank(admin);
        tl.acceptOwnershipOf(list);
    }

    function test_theTimelockOwnsEverything() public view {
        assertEq(oracle.owner(), address(tl));
        assertEq(pools.owner(), address(tl));
        assertEq(swaps.owner(), address(tl));
        assertEq(margins.owner(), address(tl));
        assertEq(caps.owner(), address(tl));
    }

    function test_noDelayUnder48Hours() public {
        vm.expectRevert(ImperionTimelock.BadDelay.selector);
        new ImperionTimelock(admin, 47 hours);
        bytes memory data = abi.encodeCall(RatePools.setPool, (borrowPool, 0.04e18, 0.2e18, 0.002e18));
        vm.prank(admin);
        vm.expectRevert(ImperionTimelock.EtaTooSoon.selector);
        tl.queue(address(pools), 0, data, block.timestamp + 47 hours);
    }

    function test_aRuleChangeWaits48Hours() public {
        bytes memory data = abi.encodeCall(RatePools.setPool, (borrowPool, 0.04e18, 0.2e18, 0.002e18));
        uint256 eta = block.timestamp + 48 hours;
        vm.prank(admin);
        tl.queue(address(pools), 0, data, eta);
        vm.prank(admin);
        vm.expectRevert(ImperionTimelock.NotReady.selector);
        tl.execute(address(pools), 0, data, eta);
        // the owner of the contracts is the timelock: nobody can skip the wait
        vm.prank(owner);
        vm.expectRevert(ImperionAuth.NotOwner.selector);
        pools.setPool(borrowPool, 0.04e18, 0.2e18, 0.002e18);
        vm.warp(eta);
        vm.prank(admin);
        tl.execute(address(pools), 0, data, eta);
        assertEq(pools.pool(borrowPool).width, 0.04e18);
    }

    function test_boundsHoldEvenThroughTheTimelock() public {
        bytes memory data = abi.encodeCall(RatePools.setPool, (borrowPool, 0.03e18, 0.2e18, 0.5e18)); // a 50% fee
        uint256 eta = block.timestamp + 48 hours;
        vm.prank(admin);
        tl.queue(address(pools), 0, data, eta);
        vm.warp(eta);
        vm.prank(admin);
        vm.expectPartialRevert(ImperionTimelock.CallFailed.selector);
        tl.execute(address(pools), 0, data, eta);
    }

    function test_theGuardianStillHaltsAtOnce() public {
        vm.prank(guardian);
        oracle.setHalted(mid, true);
        assertEq(oracle.status(mid), 2);
    }
}
