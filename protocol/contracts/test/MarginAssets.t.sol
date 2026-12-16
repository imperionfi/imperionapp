// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";
import {MarginAssets} from "../src/MarginAssets.sol";
import {ImperionAuth} from "../src/governance/ImperionAuth.sol";
import {MockFeed, MockToken} from "./mocks/MockMorpho.sol";

/// @notice Stock tokens as margin, valued on their Chainlink feed with a haircut.
contract MarginAssetsTest is System {
    function setUp() public {
        _setupSystem();
    }

    function test_valueWithHaircut() public view {
        (uint256 v, bool fresh, bool ok) = margins.price(address(stock), 10e18);
        assertEq(v, 1_000e6); // 10 shares at 100 dollars, USDG at one dollar
        assertTrue(fresh && ok);
        assertEq(margins.marginValue(address(stock), 10e18), 700e6); // 30% haircut
    }

    function test_staleFeedTakesTheLargerHaircut() public {
        _wait(1 days + 1);
        assertEq(margins.marginValue(address(stock), 10e18), 500e6); // 50% while stale
        stockFeed.set(100e8, block.timestamp);
        assertEq(margins.marginValue(address(stock), 10e18), 700e6);
    }

    function test_brokenFeedCountsZero() public {
        stockFeed.setBroken(true);
        assertEq(margins.marginValue(address(stock), 10e18), 0);
        (,, bool ok) = margins.price(address(stock), 10e18);
        assertFalse(ok);
    }

    function test_usdgPriceIsUsedOnlyWhenSensible() public {
        usdgFeed.set(1.25e8, block.timestamp); // USDG at 1.25 dollars: 1,000 dollars is 800 USDG
        (uint256 v,,) = margins.price(address(stock), 10e18);
        assertEq(v, 800e6);
        usdgFeed.set(5e8, block.timestamp); // nonsense: one to one
        (v,,) = margins.price(address(stock), 10e18);
        assertEq(v, 1_000e6);
    }

    function test_listingBounds() public {
        MockToken t = new MockToken("TSLA", 18);
        MockFeed f = new MockFeed(8, 300e8, "TSLA");
        vm.startPrank(owner);
        vm.expectRevert(MarginAssets.BadParams.selector);
        margins.list(address(t), address(f), 1 days, 100, 5000); // haircut under 5%
        vm.expectRevert(MarginAssets.BadParams.selector);
        margins.list(address(t), address(f), 1 days, 3000, 2000); // stale under fresh
        vm.expectRevert(MarginAssets.BadParams.selector);
        margins.list(address(t), address(f), 5 days, 3000, 5000); // heartbeat over 4 days
        vm.expectRevert(abi.encodeWithSelector(MarginAssets.NoCode.selector, address(0xdead)));
        margins.list(address(0xdead), address(f), 1 days, 3000, 5000);
        margins.list(address(t), address(f), 1 days, 3000, 5000);
        vm.stopPrank();
        vm.expectRevert(ImperionAuth.NotOwner.selector);
        margins.list(address(t), address(f), 1 days, 3000, 5000);
        assertEq(margins.tokenCount(), 2);
    }

    function test_stockMarginCountsTowardEquity() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 1_100e6);
        int256 before = swaps.equity(id);
        vm.prank(alice);
        swaps.addMargin(id, address(stock), 10e18);
        assertEq(swaps.equity(id), before + 700e6);
        assertEq(swaps.collateral(id, address(stock)), 10e18);
        assertEq(swaps.tokensOf(id).length, 1);
        // with stock margin, USDG can come out
        vm.prank(alice);
        swaps.withdrawMargin(id, address(usdg), 600e6, alice);
        // and the stock back while the rest covers it
        vm.prank(alice);
        vm.expectPartialRevert(ImperionSwaps.BelowInitialMargin.selector);
        swaps.withdrawMargin(id, address(stock), 10e18, alice);
        vm.prank(alice);
        swaps.withdrawMargin(id, address(stock), 1e18, alice);
        assertEq(swaps.collateral(id, address(stock)), 9e18);
    }

    function test_onlyListedUnpausedTokensAndAtMostThree() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        MockToken other = new MockToken("X", 18);
        other.mint(alice, 1e18);
        vm.prank(alice);
        other.approve(address(swaps), 1e18);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ImperionSwaps.TokenNotAccepted.selector, address(other)));
        swaps.addMargin(id, address(other), 1e18);
        vm.prank(guardian);
        margins.setPaused(address(stock), true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ImperionSwaps.TokenNotAccepted.selector, address(stock)));
        swaps.addMargin(id, address(stock), 1e18);
        vm.prank(guardian);
        margins.setPaused(address(stock), false);
        // three tokens fill the slots
        address[3] memory ts;
        for (uint256 i; i < 3; i++) {
            MockToken t = i == 0 ? stock : new MockToken("S", 18);
            if (i > 0) {
                vm.prank(owner);
                margins.list(address(t), address(stockFeed), 1 days, 3000, 5000);
                t.mint(alice, 1e18);
                vm.prank(alice);
                t.approve(address(swaps), 1e18);
            }
            ts[i] = address(t);
            vm.prank(alice);
            swaps.addMargin(id, address(t), 1e18);
        }
        MockToken fourth = new MockToken("F", 18);
        vm.prank(owner);
        margins.list(address(fourth), address(stockFeed), 1 days, 3000, 5000);
        fourth.mint(alice, 1e18);
        vm.prank(alice);
        fourth.approve(address(swaps), 1e18);
        vm.prank(alice);
        vm.expectRevert(ImperionSwaps.TooManyTokens.selector);
        swaps.addMargin(id, address(fourth), 1e18);
    }

    function test_settlementReturnsStockMargin() public {
        uint256 id = _open(alice, borrowPool, true, 100_000e6, 2_000e6);
        vm.prank(alice);
        swaps.addMargin(id, address(stock), 5e18);
        _wait(30 days);
        swaps.settle(id);
        assertEq(swaps.owedToken(alice, address(stock)), 5e18);
        vm.prank(alice);
        swaps.claimToken(address(stock), alice);
        assertEq(stock.balanceOf(alice), 1_000_000e18);
    }
}
