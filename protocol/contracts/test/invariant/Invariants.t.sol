// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {System} from "../utils/System.sol";
import {Handler} from "./Handler.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {console2} from "forge-std/console2.sol";

/// @notice What must hold whatever anyone does, in any order.
contract InvariantsTest is System {
    Handler h;
    bytes32 longPool;

    function setUp() public {
        _setupSystem();
        _lend(lender, 1_000_000_000e6);
        _borrow(borrower, 900_000_000e6);
        vm.prank(owner);
        longPool = pools.createPool(mid, 0, 180 days, 0.03e18, 0.2e18, 0.002e18);
        _liquidity(longPool, 1_000_000e6);
        h = new Handler(swaps, caps, morpho, irm, usdg, stock, stockFeed, mp, borrowPool, supplyPool, longPool);
        vm.startPrank(owner);
        pools.setVault(address(h), true);
        // a wide jump allowance, so the breaker does not stop most actions and the invariants see busy pools
        oracle.setMaxJump(1e18);
        vm.stopPrank();
        targetContract(address(h));
    }

    function afterInvariant() public view {
        console2.log("opened", h.opened(), "ended", h.ended());
        console2.log("opened for 180 days", h.openedLong());
        console2.log("liquidated", h.liquidated(), "caps", h.capsBought());
    }

    /// @notice The swaps contract always holds at least every open swap's USDG margin plus everything credited.
    function invariant_swapsHoldWhatTheyOwe() public view {
        uint256 need;
        for (uint256 i; i < h.openCount(); i++) need += swaps.position(h.open(i)).margin;
        for (uint256 i; i < h.actorCount(); i++) need += swaps.owed(h.actors(i));
        assertGe(usdg.balanceOf(address(swaps)), need);
    }

    /// @notice Every open earn position's deposit is in Morpho, held by the swaps contract.
    function invariant_earnDepositsAreInMorpho() public view {
        uint256 shares;
        for (uint256 i; i < h.openCount(); i++) shares += swaps.position(h.open(i)).earnShares;
        assertEq(morpho.position(mid, address(swaps)).supplyShares, shares);
    }

    /// @notice The pools contract holds at least the cash of every pool.
    function invariant_poolsHoldTheirCash() public view {
        assertGe(usdg.balanceOf(address(pools)), pools.pool(borrowPool).cash + pools.pool(supplyPool).cash + pools.pool(longPool).cash);
    }

    /// @notice The pools' totals are exactly the open swaps, and open interest on the market is every term's.
    function invariant_totalsAreTheOpenSwaps() public view {
        uint256 pay;
        uint256 recvB;
        uint256 recvS;
        uint256 payL;
        uint256 recvL;
        for (uint256 i; i < h.openCount(); i++) {
            ImperionSwaps.Position memory p = swaps.position(h.open(i));
            if (p.pool == borrowPool) {
                if (p.payFixed) pay += p.notional;
                else recvB += p.notional;
            } else if (p.pool == longPool) {
                assertEq(p.term, 180 days);
                if (p.payFixed) payL += p.notional;
                else recvL += p.notional;
            } else {
                recvS += p.notional;
            }
        }
        assertEq(pools.pool(borrowPool).payNotional, pay);
        assertEq(pools.pool(borrowPool).recvNotional, recvB);
        assertEq(pools.pool(longPool).payNotional, payL);
        assertEq(pools.pool(longPool).recvNotional, recvL);
        assertEq(pools.pool(supplyPool).recvNotional, recvS);
        assertEq(pools.grossNotional(mid, 0), pay + recvB + payL + recvL);
        assertEq(pools.grossNotional(mid, 1), recvS);
    }

    /// @notice A pool never counts more than its swaps will pay it, at 30 days and at 180.
    function invariant_poolValueIsConservative() public view {
        int256 traders;
        int256 tradersL;
        for (uint256 i; i < h.openCount(); i++) {
            uint256 id = h.open(i);
            bytes32 p = swaps.position(id).pool;
            if (p == borrowPool) traders += swaps.result(id);
            else if (p == longPool) tradersL += swaps.result(id);
        }
        assertLe(pools.openResult(borrowPool) + traders, 0);
        assertLe(pools.openResult(longPool) + tradersL, 0);
    }

    /// @notice Every open cap's largest payout is set aside in its own pool, and the caps contract holds what it
    ///         credited.
    function invariant_capsAreFullyBacked() public view {
        uint256 reserved;
        uint256 reservedL;
        for (uint256 i; i < h.capCount(); i++) {
            if (caps.cap(h.capIds(i)).pool == longPool) reservedL += caps.cap(h.capIds(i)).reserve;
            else reserved += caps.cap(h.capIds(i)).reserve;
        }
        assertEq(pools.pool(borrowPool).capReserve, reserved);
        assertEq(pools.pool(longPool).capReserve, reservedL);
        uint256 owedAll;
        for (uint256 i; i < h.actorCount(); i++) owedAll += caps.owed(h.actors(i));
        assertGe(usdg.balanceOf(address(caps)), owedAll);
    }

    /// @notice Every open swap has a token held by someone, and a loss limit.
    function invariant_everySwapHasAnOwnerAndALossLimit() public view {
        for (uint256 i; i < h.openCount(); i++) {
            uint256 id = h.open(i);
            assertTrue(swaps.ownerOf(id) != address(0));
            assertGt(swaps.position(id).lossLimit, 0);
        }
    }
}
