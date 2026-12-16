// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ForkSetup} from "./ForkSetup.sol";
import {ImperionBurnPot} from "../../src/token/ImperionBurnPot.sol";
import {ImperionSplitter} from "../../src/token/ImperionSplitter.sol";
import {ILaunchFactory, ILaunchFeeEscrow, IBurnable} from "../../src/token/ILaunch.sol";

interface ICurveBuy {
    function buy(uint256, uint256, address) external payable returns (uint256);
}

/// @notice The splitter and the burn pot against the real launch factory on a copy of Robinhood Chain: a token
///         launched the way the Imperion token will be (from the dev wallet, tax to the splitter), real trades paying
///         the 3% tax, the sweep dividing it, and a burn that lowers the real total supply.
///         The factory's address is not kept in this repository: set LAUNCH_FACTORY (the rehearsal reads it from the
///         owner's private notes). Without it these tests skip.
contract TokenForkTest is ForkSetup {
    ILaunchFactory factory;
    ImperionBurnPot pot;
    ImperionSplitter splitter;
    address bot = makeAddr("bot");
    address dev = makeAddr("dev");
    address payable owner = payable(makeAddr("owner"));
    address buyer = makeAddr("buyer");

    function _setUp() internal returns (bool) {
        address f = vm.envOr("LAUNCH_FACTORY", address(0));
        if (f == address(0)) {
            vm.skip(true);
            return false;
        }
        if (!_fork()) return false;
        factory = ILaunchFactory(f);
        uint64 n = vm.getNonce(bot);
        vm.startPrank(bot);
        pot = new ImperionBurnPot(bot, factory, vm.computeCreateAddress(bot, n + 1), dev);
        splitter = new ImperionSplitter(owner, payable(address(pot)), ILaunchFeeEscrow(factory.feeEscrow()), 8000, 2000);
        vm.stopPrank();
        vm.deal(buyer, 50 ether);
        return true;
    }

    function _launch(address from, address recipient, uint16 tax) internal returns (address t) {
        ILaunchFactory.TokenParams memory p;
        p.name = "Rehearsal";
        p.symbol = "RHRSL";
        p.logo = "";
        p.description = "fork test";
        p.creatorFeeRecipient = recipient;
        p.creatorTaxBps = tax;
        p.salt = keccak256(abi.encode(from, recipient, tax, block.timestamp));
        uint256 fee = factory.launchFee();
        vm.deal(from, fee + 1 ether);
        address[] memory ex = new address[](1);
        ex[0] = from;
        vm.prank(from);
        (t,) = factory.launchToken{value: fee}(p, 0, address(0), ex);
    }

    function test_setTokenOnARealLaunch() public {
        if (!_setUp()) return;
        address wrong = _launch(makeAddr("someone else"), address(splitter), 300);
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(ImperionBurnPot.WrongDeployer.selector, makeAddr("someone else")));
        pot.setToken(wrong);
        address t = _launch(dev, address(splitter), 300);
        vm.prank(bot);
        pot.setToken(t);
        assertEq(address(pot.token()), t);
    }

    function test_realTaxSplitsAndTheSupplyFalls() public {
        if (!_setUp()) return;
        address t = _launch(dev, address(splitter), 300);
        vm.prank(bot);
        pot.setToken(t);
        ICurveBuy curve = ICurveBuy(factory.getLaunchedToken(t).curve);
        vm.warp(block.timestamp + 60); // past the launch-second tax
        for (uint256 i; i < 6; i++) {
            vm.prank(buyer);
            curve.buy{value: 0.2 ether}(0.2 ether, 0, buyer);
        }
        uint256 before = owner.balance;
        splitter.sweep();
        uint256 toOwner = owner.balance - before;
        uint256 toPot = address(pot).balance;
        assertGt(toOwner, 0);
        assertGt(toPot, 0);
        assertApproxEqAbs(toOwner * 2000, toPot * 8000, 8000 * 3);
        vm.warp(block.timestamp + 31 minutes);
        uint256 supply = IBurnable(t).totalSupply();
        (uint256 spent, uint256 burned) = pot.burn(0);
        assertGt(spent, 0);
        assertGt(burned, 0);
        assertEq(supply - IBurnable(t).totalSupply(), burned, "total supply fell by exactly the burn");
    }
}
