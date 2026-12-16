// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Setup} from "./Setup.sol";
import {RatePools} from "../../src/RatePools.sol";
import {ImperionSwaps} from "../../src/ImperionSwaps.sol";
import {MarginAssets} from "../../src/MarginAssets.sol";
import {ImperionCaps} from "../../src/ImperionCaps.sol";
import {MockFeed, MockToken} from "../mocks/MockMorpho.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice The whole swap desk on a mock Morpho market: oracle (warmed up), margin assets with a stock token, pools for
///         the borrow and supply rate over 30 days with liquidity, and the swaps contract.
abstract contract System is Setup {
    RatePools pools;
    ImperionSwaps swaps;
    MarginAssets margins;
    ImperionCaps caps;
    MockToken stock;
    MockFeed stockFeed;
    MockFeed usdgFeed;
    bytes32 borrowPool;
    bytes32 supplyPool;
    uint256 clock;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address keeper = makeAddr("keeper");

    function _setupSystem() internal {
        _setupMorpho();
        _setupOracle();
        clock = block.timestamp;
        // warm the time-averaged rate: two hours of pokes
        for (uint256 i; i < 16; i++) {
            _wait(450);
            oracle.poke(mid);
        }
        usdgFeed = new MockFeed(8, 1e8, "USDG / USD");
        stockFeed = new MockFeed(8, 100e8, "STOCK (24/7)");
        stock = new MockToken("NVDA", 18);
        margins = new MarginAssets(owner, guardian, address(usdgFeed));
        vm.prank(owner);
        margins.list(address(stock), address(stockFeed), 1 days, 3000, 5000);
        pools = new RatePools(owner, guardian, IERC20(address(usdg)), oracle);
        swaps = new ImperionSwaps(owner, guardian, IERC20(address(usdg)), oracle, pools, margins);
        caps = new ImperionCaps(owner, guardian, pools);
        vm.startPrank(owner);
        pools.setDesks(address(swaps), address(caps));
        pools.setVault(address(this), true);
        pools.setOiCap(5000);
        borrowPool = pools.createPool(mid, 0, 30 days, 0.03e18, 0.2e18, 0.002e18);
        supplyPool = pools.createPool(mid, 1, 30 days, 0.03e18, 0.2e18, 0.002e18);
        vm.stopPrank();
        _liquidity(borrowPool, 1_000_000e6);
        _liquidity(supplyPool, 1_000_000e6);
        for (uint256 i; i < 3; i++) {
            address who = [alice, bob, keeper][i];
            usdg.mint(who, 10_000_000e6);
            stock.mint(who, 1_000_000e18);
            vm.startPrank(who);
            usdg.approve(address(swaps), type(uint256).max);
            usdg.approve(address(caps), type(uint256).max);
            stock.approve(address(swaps), type(uint256).max);
            vm.stopPrank();
        }
    }

    /// @dev The clock lives in storage: with the IR optimizer block.timestamp can read the same inside a function.
    function _wait(uint256 dt) internal {
        if (clock == 0) clock = block.timestamp;
        clock += dt;
        vm.warp(clock);
        // Morpho keeps accruing on its own whenever anyone touches it
    }

    function _liquidity(bytes32 pool, uint256 amount) internal {
        usdg.mint(address(this), amount);
        usdg.approve(address(pools), amount);
        pools.deposit(pool, amount);
    }

    function _params(bytes32 pool, bool payFixed, uint256 notional, uint256 margin, address to)
        internal
        view
        returns (ImperionSwaps.OpenParams memory o)
    {
        o.pool = pool;
        o.payFixed = payFixed;
        o.notional = notional;
        o.margin = margin;
        o.limitRate = payFixed ? type(uint256).max : 0;
        o.recipient = to;
        o.deadline = block.timestamp + 1;
    }

    function _open(address who, bytes32 pool, bool payFixed, uint256 notional, uint256 margin) internal returns (uint256 id) {
        ImperionSwaps.OpenParams memory o = _params(pool, payFixed, notional, margin, who);
        vm.prank(who);
        id = swaps.open(o);
    }
}
