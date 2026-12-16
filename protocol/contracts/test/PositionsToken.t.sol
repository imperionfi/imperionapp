// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "./utils/System.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";
import {ImperionPositions} from "../src/ImperionPositions.sol";

contract NotAReceiver {}

/// @notice Every swap is an ERC-721 token: whoever holds it owns the swap, its margin and its payout.
contract PositionsTokenTest is System {
    ImperionPositions tok;
    uint256 id;

    function setUp() public {
        _setupSystem();
        tok = swaps.positions();
        id = _open(alice, borrowPool, true, 100_000e6, 3_000e6);
    }

    function test_tokenBasics() public view {
        assertEq(tok.name(), "Imperion Swap");
        assertEq(tok.symbol(), "IMPRN-SWAP");
        assertEq(tok.desk(), address(swaps));
        assertEq(tok.ownerOf(id), alice);
        assertEq(tok.balanceOf(alice), 1);
    }

    function test_onlyTheDeskMintsAndBurns() public {
        vm.expectRevert(ImperionPositions.NotDesk.selector);
        tok.mint(alice, 99);
        vm.expectRevert(ImperionPositions.NotDesk.selector);
        tok.burn(id);
    }

    function test_theHolderOwnsTheSwap() public {
        vm.prank(alice);
        tok.transferFrom(alice, bob, id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ImperionSwaps.NotOwnerOf.selector, id));
        swaps.withdrawMargin(id, address(usdg), 100e6, alice);
        vm.prank(bob);
        swaps.withdrawMargin(id, address(usdg), 100e6, bob);
        (,,, uint256 ur) = swaps.closeValue(id);
        vm.prank(bob);
        swaps.close(id, ur, bob);
        assertEq(tok.balanceOf(bob), 0);
    }

    function test_anApprovedOperatorActsForTheHolder() public {
        vm.prank(alice);
        tok.approve(keeper, id);
        vm.prank(keeper);
        swaps.setSettings(id, true, 0.08e18, 2_000e6);
        ImperionSwaps.Position memory p = swaps.position(id);
        assertTrue(p.autoRoll);
        assertEq(p.lossLimit, 2_000e6);
    }

    function test_aContractRecipientMustAcceptTheToken() public {
        NotAReceiver c = new NotAReceiver();
        ImperionSwaps.OpenParams memory o = _params(borrowPool, true, 100_000e6, 3_000e6, address(c));
        vm.prank(alice);
        vm.expectRevert();
        swaps.open(o);
    }

    function test_idsAreNeverReused() public {
        _wait(30 days);
        swaps.settle(id);
        uint256 next = _open(alice, borrowPool, true, 100_000e6, 3_000e6);
        assertEq(next, id + 1);
    }
}
