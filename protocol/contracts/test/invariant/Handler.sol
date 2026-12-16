// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {ImperionCaps} from "../../src/ImperionCaps.sol";
import {RatePools} from "../../src/RatePools.sol";
import {RateOracle} from "../../src/RateOracle.sol";
import {MockMorpho, MockIrm, MockToken, MockFeed} from "../mocks/MockMorpho.sol";
import {MarketParams} from "../../src/interfaces/IMorpho.sol";

/// @notice Drives the desk with random but valid actions: swaps opened both ways, earn positions, margin in and out,
///         closes, settlements, stops, liquidations, caps, liquidity in and out, Morpho's rate moving and time passing.
///         Swaps and caps on the borrow rate go to the 30 day or the 180 day pool.
contract Handler is Test {
    ImperionSwaps public swaps;
    ImperionCaps public caps;
    RatePools public pools;
    RateOracle public oracle;
    MockMorpho public morpho;
    MockIrm public irm;
    MockToken public usdg;
    MockToken public stock;
    MockFeed public stockFeed;
    MarketParams public mp;
    bytes32 public borrowPool;
    bytes32 public supplyPool;
    bytes32 public longPool;
    uint256 public clock;

    uint256[] public open;
    uint256[] public capIds;
    address[] public actors;
    mapping(bytes4 => uint256) public calls;
    uint256 public opened;
    uint256 public openedLong;
    uint256 public ended;
    uint256 public liquidated;
    uint256 public capsBought;

    constructor(ImperionSwaps s, ImperionCaps c, MockMorpho m, MockIrm i, MockToken u, MockToken st, MockFeed sf, MarketParams memory p, bytes32 bp, bytes32 sp, bytes32 lp) {
        swaps = s;
        caps = c;
        pools = s.pools();
        oracle = s.oracle();
        morpho = m;
        irm = i;
        usdg = u;
        stock = st;
        stockFeed = sf;
        mp = p;
        borrowPool = bp;
        supplyPool = sp;
        longPool = lp;
        clock = block.timestamp;
        for (uint256 k; k < 3; k++) {
            address a = makeAddr(string.concat("actor", vm.toString(k)));
            actors.push(a);
            usdg.mint(a, 1e15);
            stock.mint(a, 1e24);
            vm.startPrank(a);
            usdg.approve(address(swaps), type(uint256).max);
            usdg.approve(address(caps), type(uint256).max);
            stock.approve(address(swaps), type(uint256).max);
            vm.stopPrank();
        }
        usdg.mint(address(this), 1e15);
        usdg.approve(address(pools), type(uint256).max);
    }

    function openCount() external view returns (uint256) {
        return open.length;
    }

    function capCount() external view returns (uint256) {
        return capIds.length;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function _actor(uint256 s) internal view returns (address) {
        return actors[s % actors.length];
    }

    function _drop(uint256 k) internal {
        ended++;
        open[k] = open[open.length - 1];
        open.pop();
    }

    function warp(uint32 dt) external {
        calls[this.warp.selector]++;
        clock += bound(dt, 1, 5 days);
        vm.warp(clock);
        stockFeed.set(stockFeed.answer(), block.timestamp);
    }

    function moveRate(uint8 mult) external {
        calls[this.moveRate.selector]++;
        morpho.accrueInterest(mp);
        irm.setRate((uint256(5e16) / 365 days) * bound(mult, 0, 8));
    }

    function moveStock(uint16 price) external {
        calls[this.moveStock.selector]++;
        stockFeed.set(int256(bound(price, 20, 300)) * 1e8, block.timestamp);
    }

    function _pool(uint8 which) internal view returns (bytes32) {
        uint8 w = which % 3;
        return w == 0 ? borrowPool : w == 1 ? supplyPool : longPool;
    }

    function provide(uint64 amount, uint8 which) external {
        calls[this.provide.selector]++;
        pools.deposit(_pool(which), bound(amount, 1e6, 2_000_000e6));
    }

    function takeOut(uint64 shares, uint8 which) external {
        calls[this.takeOut.selector]++;
        bytes32 p = _pool(which);
        uint256 s = bound(shares, 1, pools.sharesOf(p, address(this)) + 1);
        try pools.withdraw(p, s, address(this)) {} catch {}
    }

    function openSwap(uint256 who, uint64 n, bool pay, uint16 marginBps, bool long) external {
        calls[this.openSwap.selector]++;
        uint256 notional = bound(n, 100e6, 2_000_000e6);
        ImperionSwaps.OpenParams memory o;
        o.pool = long ? longPool : borrowPool;
        o.payFixed = pay;
        o.notional = notional;
        o.margin = swaps.initialMargin(notional, long ? 180 days : 30 days) + (notional * bound(marginBps, 0, 500)) / 10_000;
        o.limitRate = pay ? type(uint256).max : 0;
        o.recipient = _actor(who);
        o.deadline = block.timestamp;
        vm.prank(_actor(who));
        try swaps.open(o) returns (uint256 id) {
            open.push(id);
            opened++;
            if (long) openedLong++;
        } catch {}
    }

    function openEarn(uint256 who, uint64 amount) external {
        calls[this.openEarn.selector]++;
        ImperionSwaps.EarnParams memory e = ImperionSwaps.EarnParams(supplyPool, bound(amount, 200e6, 1_000_000e6), 0, false, 0, _actor(who), block.timestamp);
        vm.prank(_actor(who));
        try swaps.openEarn(e) returns (uint256 id) {
            open.push(id);
            opened++;
        } catch {}
    }

    function addStock(uint256 k, uint64 amount) external {
        calls[this.addStock.selector]++;
        if (open.length == 0) return;
        uint256 id = open[k % open.length];
        address o = swaps.ownerOf(id);
        vm.prank(o);
        try swaps.addMargin(id, address(stock), bound(amount, 1e15, 1e21)) {} catch {}
    }

    function withdrawSome(uint256 k, uint64 amount) external {
        calls[this.withdrawSome.selector]++;
        if (open.length == 0) return;
        uint256 id = open[k % open.length];
        address o = swaps.ownerOf(id);
        vm.prank(o);
        try swaps.withdrawMargin(id, address(usdg), bound(amount, 1, 10_000e6), o) {} catch {}
    }

    function close(uint256 k) external {
        calls[this.close.selector]++;
        if (open.length == 0) return;
        uint256 i = k % open.length;
        uint256 id = open[i];
        address o = swaps.ownerOf(id);
        uint256 limit = swaps.position(id).payFixed ? 0 : type(uint256).max;
        vm.prank(o);
        try swaps.close(id, limit, o) {
            _drop(i);
        } catch {}
    }

    function settle(uint256 k) external {
        calls[this.settle.selector]++;
        if (open.length == 0) return;
        uint256 i = k % open.length;
        try swaps.settle(open[i]) {
            _drop(i);
        } catch {}
    }

    function stop(uint256 k) external {
        calls[this.stop.selector]++;
        if (open.length == 0) return;
        uint256 i = k % open.length;
        try swaps.stop(open[i]) {
            _drop(i);
        } catch {}
    }

    function liquidate(uint256 k, uint32 wait) external {
        calls[this.liquidate.selector]++;
        if (open.length == 0) return;
        uint256 i = k % open.length;
        uint256 id = open[i];
        try swaps.startAuction(id) {} catch {}
        if (swaps.position(id).auctionAt == 0) return;
        clock += bound(wait, 0, 2 hours);
        vm.warp(clock);
        vm.prank(_actor(k + 1));
        try swaps.liquidate(id, type(uint256).max) {
            liquidated++;
            _drop(i);
        } catch {}
    }

    function buyCap(uint256 who, uint64 n, uint64 strike, bool long) external {
        calls[this.buyCap.selector]++;
        vm.prank(_actor(who));
        try caps.buy(long ? longPool : borrowPool, bound(n, 1_000e6, 1_000_000e6), bound(strike, 0, 0.3e18), type(uint256).max, _actor(who), block.timestamp) returns (uint256 id) {
            capIds.push(id);
            capsBought++;
        } catch {}
    }

    function settleCap(uint256 k) external {
        calls[this.settleCap.selector]++;
        if (capIds.length == 0) return;
        uint256 i = k % capIds.length;
        try caps.settle(capIds[i]) {
            capIds[i] = capIds[capIds.length - 1];
            capIds.pop();
        } catch {}
    }
}
