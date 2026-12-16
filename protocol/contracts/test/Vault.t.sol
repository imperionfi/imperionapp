// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionVault} from "../src/ImperionVault.sol";
import {ImperionAuth} from "../src/governance/ImperionAuth.sol";

/// @notice Liquidity vaults: USDG spread over rate pools by target weights, earning their swap and cap fees.
contract VaultTest is System {
    ImperionVault vault;
    bytes32 week;
    address lp = makeAddr("lp");

    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
        vault = new ImperionVault(owner, guardian, pools, "Imperion Liquidity", "iLIQ");
        vm.startPrank(owner);
        week = pools.createPool(mid, 0, 7 days, 0.03e18, 0.2e18, 0.002e18);
        pools.setVault(address(vault), true);
        bytes32[] memory ids = new bytes32[](3);
        uint16[] memory w = new uint16[](3);
        (ids[0], ids[1], ids[2]) = (borrowPool, supplyPool, week);
        (w[0], w[1], w[2]) = (4000, 3000, 2000);
        vault.setTargets(ids, w, 1000);
        vm.stopPrank();
        usdg.mint(lp, 10_000_000e6);
        vm.prank(lp);
        usdg.approve(address(vault), type(uint256).max);
    }

    function _deposit(uint256 a) internal returns (uint256 s) {
        vm.prank(lp);
        s = vault.deposit(a, lp);
    }

    function test_depositAndRebalanceToTheTargets() public {
        _deposit(1_000_000e6);
        vault.rebalance();
        assertApproxEqAbs(pools.assetsOf(borrowPool, pools.sharesOf(borrowPool, address(vault))), 400_000e6, 2);
        assertApproxEqAbs(pools.assetsOf(supplyPool, pools.sharesOf(supplyPool, address(vault))), 300_000e6, 2);
        assertApproxEqAbs(pools.assetsOf(week, pools.sharesOf(week, address(vault))), 200_000e6, 2);
        assertApproxEqAbs(usdg.balanceOf(address(vault)), 100_000e6, 2);
        assertApproxEqAbs(vault.totalAssets(), 1_000_000e6, 4);
    }

    function test_feesRaiseTheSharePrice() public {
        _deposit(1_000_000e6);
        vault.rebalance();
        uint256 p0 = vault.convertToAssets(1e12);
        // traders pay fees into the pools the vault is in; their swaps balance so the result nets out
        _open(alice, borrowPool, true, 2_000_000e6, 60_000e6);
        _open(bob, borrowPool, false, 2_000_000e6, 60_000e6);
        uint256 p1 = vault.convertToAssets(1e12);
        assertGt(p1, p0, "the fees are the vault's share of the pool");
    }

    function test_withdrawalsArePaidFromIdleThenFreePoolLiquidity() public {
        _deposit(1_000_000e6);
        vault.rebalance();
        assertApproxEqAbs(vault.maxWithdraw(lp), 1_000_000e6, 10);
        vm.prank(lp);
        vault.withdraw(500_000e6, lp, lp);
        assertEq(usdg.balanceOf(lp), 9_500_000e6);
    }

    function test_liquidityBackingOpenSwapsStaysUntilTheyEnd() public {
        _deposit(1_000_000e6);
        vault.rebalance();
        // the borrow pool holds the test's own 1,000,000 too; fill most of its capacity
        uint256 k = pools.capacity(borrowPool);
        _open(alice, borrowPool, true, (k * 9) / 10, k / 20);
        assertLt(vault.maxWithdraw(lp), 1_000_000e6, "part is backing the swaps");
        uint256 m = vault.maxWithdraw(lp);
        vm.prank(lp);
        vault.withdraw(m, lp, lp);
        vm.prank(lp);
        vm.expectRevert();
        vault.withdraw(10_000e6, lp, lp);
    }

    function test_targetsAreTheTimelocksAndAddUp() public {
        bytes32[] memory ids = new bytes32[](1);
        uint16[] memory w = new uint16[](1);
        (ids[0], w[0]) = (borrowPool, 9000);
        vm.expectRevert(ImperionAuth.NotOwner.selector);
        vault.setTargets(ids, w, 1000);
        vm.startPrank(owner);
        vm.expectRevert(ImperionVault.BadTargets.selector);
        vault.setTargets(ids, w, 500); // does not add up to 10,000
        vm.expectRevert(ImperionVault.BadTargets.selector);
        vault.setTargets(ids, w, 100); // too little idle
        vm.stopPrank();
    }

    function test_aDroppedPoolIsEmptiedAndCountedOnce() public {
        _deposit(1_000_000e6);
        vault.rebalance();
        uint256 t0 = vault.totalAssets();
        bytes32[] memory ids = new bytes32[](2);
        uint16[] memory w = new uint16[](2);
        (ids[0], ids[1]) = (borrowPool, supplyPool);
        (w[0], w[1]) = (5000, 4000);
        vm.prank(owner);
        vault.setTargets(ids, w, 1000);
        assertApproxEqAbs(vault.totalAssets(), t0, 2, "the dropped pool still counts, once");
        vault.rebalance();
        assertEq(pools.sharesOf(week, address(vault)), 0);
        assertApproxEqAbs(vault.totalAssets(), t0, 4);
    }

    function test_guardianPausesDeposits() public {
        vm.prank(guardian);
        vault.setDepositsPaused(true);
        assertEq(vault.maxDeposit(lp), 0);
        vm.prank(lp);
        vm.expectRevert();
        vault.deposit(1e6, lp);
    }

    function test_firstDepositCannotBeInflated() public {
        // a donation before the first deposit does not steal it (virtual shares)
        usdg.mint(address(this), 1_000_000e6);
        usdg.transfer(address(vault), 1_000_000e6);
        uint256 s = _deposit(1_000e6);
        assertGt(s, 0);
        vm.prank(lp);
        uint256 back = vault.redeem(s, lp, lp);
        assertGt(back, 990e6, "keeps nearly all of a small deposit");
    }
}
