// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Setup} from "./utils/Setup.sol";
import {RateOracle} from "../src/RateOracle.sol";
import {ImperionAuth} from "../src/governance/ImperionAuth.sol";
import {MorphoMath} from "../src/libraries/MorphoMath.sol";
import {IMorpho, MarketParams, Market} from "../src/interfaces/IMorpho.sol";
import {MockToken} from "./mocks/MockMorpho.sol";

contract RateOracleTest is Setup {
    function setUp() public {
        _setupMorpho();
        _setupOracle();
    }

    function test_listOnlyUsdgMarketsWithAnEnabledModel() public {
        MockToken fake = new MockToken("USDG", 6);
        bytes32 other = morpho.createMarket(MarketParams(address(fake), address(coll), address(mOracle), address(irm), 0.8e18));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(RateOracle.NotUsdg.selector, address(fake)));
        oracle.list(other);
        vm.prank(owner);
        vm.expectRevert(); // nothing at that id: parameters hash to something else
        oracle.list(keccak256("nothing"));
        vm.expectRevert(ImperionAuth.NotOwner.selector);
        oracle.list(mid);
        assertTrue(oracle.isListed(mid));
        assertEq(oracle.marketCount(), 1);
    }

    function test_listRefusesADisabledRateModel() public {
        bytes32 other = morpho.createMarket(MarketParams(address(usdg), address(coll), address(mOracle), address(0xBEEF), 0.8e18));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(RateOracle.IrmNotEnabled.selector, address(0xBEEF)));
        oracle.list(other);
    }

    function test_indicesStartNearOneAndMatchMorphoAfterAccrual() public {
        (uint256 b0, uint256 s0) = oracle.indices(mid);
        assertApproxEqRel(b0, 1e18, 1e12);
        assertApproxEqRel(s0, 1e18, 1e12);
        vm.warp(block.timestamp + 30 days);
        (uint256 b1, uint256 s1) = oracle.indices(mid);
        morpho.accrueInterest(mp); // Morpho itself, then compare
        Market memory m = morpho.market(mid);
        assertEq(b1, MorphoMath.borrowIndex(m), "borrow index equals Morpho's own after accrual");
        assertEq(s1, MorphoMath.supplyIndex(m), "supply index equals Morpho's own after accrual");
        // 5% a year for 30 days, compounded to the third term
        assertApproxEqRel(b1 * 1e18 / b0, 1e18 + MorphoMath.wTaylorCompounded(APR5, 30 days), 1e9);
    }

    function test_feeLowersTheSupplySideOnly() public {
        morpho.setFee(mid, 0.1e18);
        (uint256 b0, uint256 s0) = oracle.indices(mid);
        vm.warp(block.timestamp + 365 days);
        (uint256 b1, uint256 s1) = oracle.indices(mid);
        morpho.accrueInterest(mp);
        Market memory m = morpho.market(mid);
        assertEq(s1, MorphoMath.supplyIndex(m));
        uint256 bg = (b1 - b0) * 1e18 / b0;
        uint256 sg = (s1 - s0) * 1e18 / s0;
        // lenders: utilization (90%) times the borrow growth, less the 10% fee
        assertApproxEqRel(sg, bg * 81 / 100, 2e15);
    }

    function test_spotRates() public view {
        (uint256 b, uint256 s, uint256 u, uint256 borrowed, uint256 supplied) = oracle.spot(mid);
        assertEq(b, APR5 * YEAR);
        assertEq(u, 0.9e18);
        assertApproxEqAbs(s, b * 9 / 10, YEAR, "per-second rounding times a year");
        assertEq(borrowed, 9_000_000e6);
        assertEq(supplied, 10_000_000e6);
    }

    function test_guardianHaltsAndOwnerDelists() public {
        vm.prank(guardian);
        oracle.setHalted(mid, true);
        vm.prank(makeAddr("nobody"));
        vm.expectRevert(ImperionAuth.NotGuardian.selector);
        oracle.setHalted(mid, false);
        vm.prank(owner);
        oracle.delist(mid);
        assertFalse(oracle.isListed(mid));
    }

    function test_indexOfABadSideReverts() public {
        vm.expectRevert(RateOracle.BadSide.selector);
        oracle.index(mid, 2);
    }

    /// @dev The borrow index holds through borrows, repays and time. It is not strictly monotone: a repay of a few
    ///      shares is rounded up to a whole unit of USDG and takes that unit off everyone's debt, so the index can fall
    ///      by one unit over the total borrowed. Swaps therefore floor the floating leg at zero.
    function testFuzz_borrowIndexHoldsThroughActivity(uint64 a, uint64 b, uint32 dt) public {
        uint256 i0 = oracle.index(mid, 0);
        uint256 extra = bound(a, 1, 900_000e6);
        _borrow(makeAddr("x"), extra);
        vm.warp(block.timestamp + bound(dt, 0, 30 days));
        uint256 i1 = oracle.index(mid, 0);
        uint256 slack = i0 / morpho.market(mid).totalBorrowAssets + 1;
        assertGe(i1 + slack, i0);
        uint256 shares = morpho.position(mid, makeAddr("x")).borrowShares;
        uint256 part = bound(b, 1, shares);
        usdg.mint(address(this), 2_000_000e6);
        usdg.approve(address(morpho), type(uint256).max);
        morpho.repay(mp, part, makeAddr("x"));
        assertGe(oracle.index(mid, 0) + slack * 2, i1);
    }
}
