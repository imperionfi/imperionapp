// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {RatePools} from "../src/RatePools.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";
import {ImperionAuth} from "../src/governance/ImperionAuth.sol";

/// @notice The rate pool sets the fixed price: the time-averaged rate, moved inside a band by the pool's imbalance.
contract RatePoolsTest is System {
    function setUp() public {
        _setupSystem();
        // a Morpho market large enough that its open-interest cap stays out of the way here
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
    }

    function _avg() internal view returns (uint256 a) {
        (a,,) = oracle.twar(mid, 0);
    }

    function test_capacityIsWhatTheValueCoversInTheStressMove() public view {
        // 1,000,000 USDG covering a 20% move for 30 days: 1,000,000 * 365 / (0.2 * 30) = 60.8 million
        assertApproxEqRel(pools.capacity(borrowPool), 60_833_333e6, 1e12);
        assertEq(uint256(pools.value(borrowPool)), 1_000_000e6);
    }

    function test_priceIsTheAverageMovedByImbalance() public {
        uint256 k = pools.capacity(borrowPool);
        (uint256 m0,) = pools.mid(borrowPool);
        assertEq(m0, _avg(), "no imbalance: the time-averaged rate");
        (uint256 r,) = pools.quote(borrowPool, true, 1_000_000e6);
        // width * (0 + 1,000,000) / (2k)
        assertApproxEqAbs(r, _avg() + 0.03e18 * 1_000_000e6 / (2 * k), 2);
        (uint256 rr,) = pools.quote(borrowPool, false, 1_000_000e6);
        assertApproxEqAbs(rr, _avg() - 0.03e18 * 1_000_000e6 / (2 * k), 2);
        _open(alice, borrowPool, true, 1_000_000e6, 20_000e6);
        (uint256 m1,) = pools.mid(borrowPool);
        assertGt(m1, m0, "payers lift the mid");
    }

    function test_theBandFollowsTheRateWithNoKeeper() public {
        (uint256 m0,) = pools.mid(borrowPool);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 2);
        _wait(6 hours);
        (uint256 m1,) = pools.mid(borrowPool);
        assertGt(m1, m0 + 0.04e18, "the mid follows the time-averaged rate");
    }

    function test_noTradePastCapacityExceptBackTowardZero() public {
        uint256 k = pools.capacity(borrowPool);
        vm.expectPartialRevert(RatePools.OverCapacity.selector);
        pools.quote(borrowPool, true, k + 1);
        // the market's own cap is wider here, so fill to near capacity in pieces
        _open(alice, borrowPool, true, k / 2, k / 50);
        _open(alice, borrowPool, true, k / 2 - 1, k / 50);
        vm.expectPartialRevert(RatePools.OverCapacity.selector);
        pools.quote(borrowPool, true, k / 100);
        (uint256 r,) = pools.quote(borrowPool, false, 10e6);
        assertGt(r, _avg() + 0.029e18, "near the top of the band");
    }

    function test_rateNeverBelowZero() public {
        morpho.accrueInterest(mp);
        irm.setRate(0);
        _wait(3 days);
        uint256 k = pools.capacity(borrowPool);
        (uint256 r,) = pools.quote(borrowPool, false, k / 2);
        assertEq(r, 0);
    }

    function test_refusesWhileNotReadyHaltedOrInactive() public {
        vm.prank(guardian);
        oracle.setHalted(mid, true);
        vm.expectRevert(abi.encodeWithSelector(RatePools.MarketNotOk.selector, uint8(2)));
        pools.quote(borrowPool, true, 1_000e6);
        vm.prank(guardian);
        oracle.setHalted(mid, false);
        vm.prank(guardian);
        pools.setActive(borrowPool, false);
        vm.expectRevert(abi.encodeWithSelector(RatePools.Inactive.selector, borrowPool));
        pools.quote(borrowPool, true, 1_000e6);
    }

    function test_poolBoundsAreFixedInCode() public {
        vm.startPrank(owner);
        vm.expectRevert(RatePools.BadParams.selector);
        pools.setPool(borrowPool, 0.001e18, 0.2e18, 0.002e18);
        vm.expectRevert(RatePools.BadParams.selector);
        pools.setPool(borrowPool, 0.03e18, 0.01e18, 0.002e18);
        vm.expectRevert(RatePools.BadParams.selector);
        pools.setPool(borrowPool, 0.03e18, 0.2e18, 0.02e18);
        vm.expectRevert(RatePools.BadParams.selector);
        pools.setOiCap(5001);
        vm.expectRevert(RatePools.BadParams.selector);
        pools.setProtocolShare(2001, owner);
        vm.expectRevert(abi.encodeWithSelector(RatePools.Exists.selector, borrowPool));
        pools.createPool(mid, 0, 30 days, 0.03e18, 0.2e18, 0.002e18);
        vm.stopPrank();
        vm.expectRevert(ImperionAuth.NotOwner.selector);
        pools.setPool(borrowPool, 0.03e18, 0.2e18, 0.002e18);
    }

    function test_onlyVaultsProvideLiquidityAndSharesFollowValue() public {
        vm.prank(alice);
        vm.expectRevert(RatePools.NotVault.selector);
        pools.deposit(borrowPool, 1e6);
        uint256 s0 = pools.sharesOf(borrowPool, address(this));
        _liquidity(borrowPool, 500_000e6);
        uint256 s1 = pools.sharesOf(borrowPool, address(this));
        assertApproxEqRel(s1 - s0, s0 / 2, 1e12);
        assertApproxEqAbs(pools.assetsOf(borrowPool, s1), 1_500_000e6, 2);
    }

    function test_feesStayInThePoolAndPartGoesToTheTreasuryWhenSet() public {
        (, uint256 fee) = pools.quote(borrowPool, true, 100_000e6);
        _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        assertEq(pools.pool(borrowPool).fees, fee);
        assertApproxEqAbs(uint256(pools.value(borrowPool)), 1_000_000e6 + fee, 2);
        address treasury = makeAddr("treasury");
        vm.prank(owner);
        pools.setProtocolShare(1000, treasury);
        _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        assertEq(usdg.balanceOf(treasury), fee / 10);
    }

    function test_liquidityLeavesOnlyFromWhatIsFree() public {
        uint256 k = pools.capacity(borrowPool);
        _open(alice, borrowPool, true, k / 2, k / 40);
        uint256 f = pools.free(borrowPool);
        // half the capacity used: about half the value is required
        assertApproxEqRel(f, 500_000e6, 0.01e18);
        uint256 shares = pools.sharesOf(borrowPool, address(this));
        vm.expectPartialRevert(RatePools.NotFree.selector);
        pools.withdraw(borrowPool, shares, address(this));
        pools.withdraw(borrowPool, shares / 3, address(this));
    }

    /// @dev Whatever the traders do, the pool's open result is minus the sum of theirs (to rounding).
    function testFuzz_poolMirrorsTheTraders(uint64[4] calldata sizes, uint32 dt, uint8 mult) public {
        uint256[] memory ids = new uint256[](4);
        uint256 k = pools.capacity(borrowPool);
        for (uint256 i; i < 4; i++) {
            uint256 n = bound(sizes[i], 1_000e6, k / 5);
            ids[i] = _open(i % 2 == 0 ? alice : bob, borrowPool, i % 2 == 0, n, n / 10);
        }
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * bound(mult, 0, 10));
        _wait(bound(dt, 1, 30 days));
        int256 traders;
        for (uint256 i; i < 4; i++) traders += swaps.result(ids[i]);
        int256 poolSide = pools.openResult(borrowPool);
        assertApproxEqAbs(poolSide + traders, 0, 16);
        assertLe(poolSide + traders, 0, "the pool never counts more than the traders will pay it");
    }
}
