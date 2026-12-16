// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ForkSetup} from "./ForkSetup.sol";
import {RH} from "../../script/Addresses.sol";
import {Deploy} from "../../script/Deploy.s.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {ImperionVault} from "../../src/ImperionVault.sol";
import {ImperionAuth} from "../../src/governance/ImperionAuth.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice The deploy script, run on a copy of Robinhood Chain: everything deployed, configured and handed to the
///         timelock; the admin accepts; liquidity comes in through a market's vault, whose targets already cover all
///         four terms; and at once a borrower locks and a lender earns for 7, 30, 90 and 180 days.
contract DeployForkTest is ForkSetup {
    function test_deployScriptEndToEnd() public {
        if (!_fork()) return;
        address admin = makeAddr("admin");
        address guardian = makeAddr("guardian");
        vm.setEnv("ADMIN", vm.toString(admin));
        vm.setEnv("GUARDIAN", vm.toString(guardian));
        vm.setEnv("OUT", "broadcast/fork-test.env");
        vm.setEnv("MARKETS", string.concat(vm.toString(RH.MKT_USDE), ",", vm.toString(RH.MKT_SYRUP_USDG)));
        Deploy d = new Deploy();
        Deploy.Out memory o = d.run(); // this test is the deployer
        // everything belongs to the timelock once its admin accepts, each market's vault included
        assertEq(o.vaults.length, 2);
        address[] memory owned = new address[](7);
        (owned[0], owned[1], owned[2], owned[3], owned[4], owned[5], owned[6]) =
            (address(o.oracle), address(o.margins), address(o.pools), address(o.swaps), address(o.caps), address(o.vaults[0]), address(o.vaults[1]));
        vm.prank(admin);
        o.timelock.acceptOwnershipOf(owned);
        for (uint256 i; i < owned.length; i++) assertEq(ImperionAuth(owned[i]).owner(), address(o.timelock));
        // 7, 30, 90 and 180 days on both sides of both markets, each with its rate feed
        assertEq(o.pools.poolCount(), 16);
        assertEq(o.oracle.marketCount(), 2);
        string memory written = vm.readFile("broadcast/fork-test.env");
        assertEq(vm.split(vm.split(written, "IMPERION_FEEDS=")[1], ",").length, 16);
        uint32[4] memory terms = [uint32(7 days), 30 days, 90 days, 180 days];
        uint16[4] memory weights = [uint16(600), 1_300, 1_200, 1_400];
        bytes32[2] memory mkts = [RH.MKT_USDE, RH.MKT_SYRUP_USDG];
        // each market's vault already covers its eight pools, with no timelock step
        for (uint256 m; m < 2; m++) {
            ImperionVault v = o.vaults[m];
            assertEq(v.targets().length, 8);
            assertEq(v.idleBps(), 1_000);
            for (uint256 t; t < 4; t++) {
                for (uint8 side; side < 2; side++) {
                    bytes32 id = o.pools.poolId(mkts[m], side, terms[t]);
                    (bytes32 market,, uint32 term, bool active) = o.pools.info(id);
                    assertEq(market, mkts[m]);
                    assertEq(term, terms[t]);
                    assertTrue(active);
                    assertEq(v.weightBps(id), weights[t]);
                }
            }
        }
        assertEq(o.vaults[0].symbol(), "iLIQ-USDe");
        // the average needs time; liquidity comes in through the USDe market's vault
        vm.warp(block.timestamp + 2 hours);
        address lp = makeAddr("lp");
        deal(RH.USDG, lp, 5_000_000e6);
        vm.startPrank(lp);
        IERC20(RH.USDG).approve(address(o.vaults[0]), type(uint256).max);
        o.vaults[0].deposit(5_000_000e6, lp);
        vm.stopPrank();
        o.vaults[0].rebalance();
        // straight away a borrower locks and a lender earns at every term
        address alice = makeAddr("alice");
        deal(RH.USDG, alice, 10_000_000e6);
        vm.startPrank(alice);
        IERC20(RH.USDG).approve(address(o.swaps), type(uint256).max);
        for (uint256 t; t < 4; t++) {
            bytes32 borrowPool = o.pools.poolId(RH.MKT_USDE, 0, terms[t]);
            bytes32 supplyPool = o.pools.poolId(RH.MKT_USDE, 1, terms[t]);
            assertGt(o.pools.sharesOf(borrowPool, address(o.vaults[0])), 0);
            assertGt(o.pools.sharesOf(supplyPool, address(o.vaults[0])), 0);
            assertGt(o.lens.lockQuote(borrowPool, address(0), 100_000e6).lockedRate, 0);
            ImperionSwaps.OpenParams memory p;
            p.pool = borrowPool;
            p.payFixed = true;
            p.notional = 200_000e6;
            p.margin = o.swaps.initialMargin(200_000e6, terms[t]) + 1_000e6;
            p.limitRate = type(uint256).max;
            p.recipient = alice;
            p.deadline = block.timestamp;
            uint256 id = o.swaps.open(p);
            assertEq(o.swaps.position(id).maturity, block.timestamp + terms[t]);
            uint256 e = o.swaps.openEarn(ImperionSwaps.EarnParams(supplyPool, 100_000e6, 0, false, 0, alice, block.timestamp));
            assertEq(o.swaps.position(e).term, terms[t]);
        }
        vm.stopPrank();

        // the default list: the five largest USDG markets, two of them on the same collateral. The environment is
        // shared between tests, so this runs here, after the first deploy, rather than in a test of its own.
        vm.setEnv("OUT", "broadcast/fork-test-default.env");
        vm.setEnv("MARKETS", string.concat(vm.toString(RH.MKT_USDE), ",", vm.toString(RH.MKT_SYRUP_USDG), ",", vm.toString(RH.MKT_MGLO), ",", vm.toString(RH.MKT_MGLO_2), ",", vm.toString(RH.MKT_SPUSDG)));
        Deploy.Out memory all = new Deploy().run();
        assertEq(all.oracle.marketCount(), 5);
        assertEq(all.pools.poolCount(), 40);
        assertEq(all.vaults.length, 5);
        for (uint256 i; i < 5; i++) {
            assertEq(all.vaults[i].targets().length, 8);
            for (uint256 j; j < i; j++) assertTrue(keccak256(bytes(all.vaults[i].symbol())) != keccak256(bytes(all.vaults[j].symbol())), all.vaults[i].symbol());
        }
    }
}
