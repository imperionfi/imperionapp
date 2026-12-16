// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/PoolManager.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "v4-core/types/Currency.sol";
import {ModifyLiquidityParams} from "v4-core/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "v4-core/test/PoolModifyLiquidityTest.sol";
import {ImperionBurnPot} from "../src/token/ImperionBurnPot.sol";
import {ImperionSplitter} from "../src/token/ImperionSplitter.sol";
import {ILaunchFactory, ILaunchFeeEscrow} from "../src/token/ILaunch.sol";
import {MockEscrow, MockCurve, MockFactory} from "./mocks/LaunchMocks.sol";
import {MockFixedToken} from "./mocks/Mocks.sol";

contract ImperionBurnPotTest is Test {
    PoolManager manager;
    MockEscrow escrow;
    MockFactory factory;
    ImperionBurnPot pot;
    ImperionSplitter splitter;
    MockFixedToken token;
    MockCurve curve;
    address bot = makeAddr("bot");
    address dev = makeAddr("dev");
    address payable owner = payable(makeAddr("owner"));

    function setUp() public {
        vm.warp(1_800_000_000);
        manager = new PoolManager(address(this));
        escrow = new MockEscrow();
        factory = new MockFactory(escrow, address(manager), address(0));
        uint64 n = vm.getNonce(address(this));
        pot = new ImperionBurnPot(bot, ILaunchFactory(address(factory)), vm.computeCreateAddress(address(this), n + 1), dev);
        splitter = new ImperionSplitter(owner, payable(address(pot)), ILaunchFeeEscrow(address(escrow)), 8000, 2000);
        token = new MockFixedToken(address(this), 1_000_000_000e18);
        curve = new MockCurve(token, escrow, address(splitter));
        token.transfer(address(curve), 500_000_000e18);
    }

    function _launch(address deployer, address recipient, uint16 tax, bool buyback, address pair) internal {
        ILaunchFactory.Launch memory l;
        l.exists = true;
        l.token = address(token);
        l.curve = address(curve);
        l.deployer = deployer;
        l.creatorFeeRecipient = recipient;
        l.creatorTaxBps = tax;
        l.buybackEnabled = buyback;
        l.pairToken = pair;
        l.phase = ILaunchFactory.Phase.Curve;
        factory.set(address(token), l);
    }

    function test_setTokenChecksEveryLaunchSetting() public {
        _launch(makeAddr("other"), address(splitter), 300, false, address(0));
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(ImperionBurnPot.WrongDeployer.selector, makeAddr("other")));
        pot.setToken(address(token));
        _launch(dev, makeAddr("x"), 300, false, address(0));
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(ImperionBurnPot.WrongRecipient.selector, makeAddr("x")));
        pot.setToken(address(token));
        _launch(dev, address(splitter), 200, false, address(0));
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(ImperionBurnPot.WrongTax.selector, uint16(200)));
        pot.setToken(address(token));
        _launch(dev, address(splitter), 300, true, address(0));
        vm.prank(bot);
        vm.expectRevert(ImperionBurnPot.BuybackOn.selector);
        pot.setToken(address(token));
        _launch(dev, address(splitter), 300, false, address(0xBEEF));
        vm.prank(bot);
        vm.expectRevert(ImperionBurnPot.NotEthPaired.selector);
        pot.setToken(address(token));
        _launch(dev, address(splitter), 300, false, address(0));
        vm.expectRevert(ImperionBurnPot.NotSetter.selector);
        pot.setToken(address(token));
        vm.prank(bot);
        pot.setToken(address(token));
        vm.prank(bot);
        vm.expectRevert(ImperionBurnPot.AlreadySet.selector);
        pot.setToken(address(token));
    }

    function _ready() internal {
        _launch(dev, address(splitter), 300, false, address(0));
        vm.prank(bot);
        pot.setToken(address(token));
    }

    function test_taxSplitsThenThePotBurnsAndSupplyFalls() public {
        _ready();
        // trades pay the 3% tax on the curve
        for (uint256 i; i < 5; i++) {
            vm.deal(address(this), 2 ether);
            curve.buy{value: 2 ether}(2 ether, 0, address(this));
        }
        splitter.sweep();
        uint256 tax = (10 ether * 300) / 10_000;
        assertEq(owner.balance, (tax * 8000) / 10_000);
        assertEq(address(pot).balance, tax - (tax * 8000) / 10_000);
        vm.expectRevert();
        pot.burn(0);
        vm.warp(block.timestamp + 31 minutes);
        uint256 supply = token.totalSupply();
        (uint256 spent, uint256 burned) = pot.burn(0);
        assertEq(spent, 0.06 ether); // the whole pot, under the 1% cap of the 10 ETH reserve
        assertGt(burned, 0);
        assertEq(supply - token.totalSupply(), burned, "the supply fell by exactly what was burned");
        assertEq(token.balanceOf(address(pot)), 0);
    }

    function test_theDepthCapLeavesTheRestForLater() public {
        _ready();
        vm.deal(address(pot), 1 ether); // the cap is 1% of the 10 ETH reserve
        uint256 t0 = block.timestamp; // kept in a local: via-IR may reuse an earlier block.timestamp read
        vm.warp(t0 + 31 minutes);
        (uint256 spent,) = pot.burn(0);
        assertEq(spent, 0.1 ether);
        assertEq(address(pot).balance, 0.9 ether);
        vm.expectRevert();
        pot.burn(0);
        vm.warp(t0 + 62 minutes);
        (spent,) = pot.burn(0);
        assertEq(spent, 0.1 ether);
    }

    function test_aSmallAmountWaitsADayAtMost() public {
        _ready();
        vm.deal(address(pot), 0.0005 ether);
        vm.warp(block.timestamp + 31 minutes);
        vm.expectRevert(abi.encodeWithSelector(ImperionBurnPot.TooSmall.selector, 0.0005 ether));
        pot.burn(0);
        (, uint256 nextAt, bool ready,) = pot.preview();
        assertFalse(ready);
        assertEq(nextAt, pot.startedAt() + 24 hours);
        vm.warp(pot.startedAt() + 24 hours);
        (uint256 spent,) = pot.burn(0);
        assertEq(spent, 0.0005 ether);
    }

    function test_tokensSentHereAreBurnedWhateverTheEth() public {
        _ready();
        token.transfer(address(pot), 1_000e18);
        vm.warp(block.timestamp + 31 minutes);
        uint256 supply = token.totalSupply();
        (uint256 spent, uint256 burned) = pot.burn(0);
        assertEq(spent, 0);
        assertEq(burned, 1_000e18);
        assertEq(supply - token.totalSupply(), 1_000e18);
    }

    function test_aMinimumIsHeld() public {
        _ready();
        vm.deal(address(pot), 0.05 ether);
        vm.warp(block.timestamp + 31 minutes);
        vm.expectRevert(ImperionBurnPot.Slippage.selector);
        pot.burn(type(uint256).max);
    }

    function test_burnsInTheV4PoolAfterGraduation() public {
        _ready();
        // the launch moved to an ETH/token pool (no hook in this local copy)
        PoolKey memory key = PoolKey(CurrencyLibrary.ADDRESS_ZERO, Currency.wrap(address(token)), 10_000, 200, IHooks(address(0)));
        manager.initialize(key, 2 ** 96 * 1000); // 1,000,000 tokens per ETH in raw terms
        PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(manager);
        token.approve(address(lp), type(uint256).max);
        vm.deal(address(this), 100 ether);
        lp.modifyLiquidity{value: 100 ether}(key, ModifyLiquidityParams({tickLower: 120000, tickUpper: 160000, liquidityDelta: 1e21, salt: 0}), "");
        ILaunchFactory.Launch memory l = factory.getLaunchedToken(address(token));
        l.phase = ILaunchFactory.Phase.PoolCreated;
        l.poolFee = 10_000;
        l.tickSpacing = 200;
        factory.set(address(token), l);
        vm.deal(address(pot), 5 ether);
        vm.warp(block.timestamp + 31 minutes);
        (bool open, bool onCurve, uint256 cap) = pot.market();
        assertTrue(open);
        assertFalse(onCurve);
        uint256 supply = token.totalSupply();
        (uint256 spent, uint256 burned) = pot.burn(0);
        assertGt(spent, 0);
        assertLe(spent, cap);
        assertEq(supply - token.totalSupply(), burned);
    }

    receive() external payable {}
}
