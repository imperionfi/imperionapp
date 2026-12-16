// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ImperionSplitter} from "../src/token/ImperionSplitter.sol";
import {ILaunchFactory, ILaunchFeeEscrow} from "../src/token/ILaunch.sol";
import {MockEscrow, MockCurve, MockFactory} from "./mocks/LaunchMocks.sol";
import {MockFixedToken} from "./mocks/Mocks.sol";

contract PotStub {
    address public splitter;
    address public factory;
    address public token;
    bool public refuse;

    constructor(address s, address f) {
        splitter = s;
        factory = f;
    }

    function setToken(address t) external {
        token = t;
    }

    function setRefuse(bool r) external {
        refuse = r;
    }

    receive() external payable {
        require(!refuse, "refused");
    }
}

contract Refuser {
    bool public on = true;

    function set(bool o) external {
        on = o;
    }

    receive() external payable {
        require(!on, "no");
    }

    function accept(ImperionSplitter s) external {
        s.acceptPayee();
    }

    function collect(ImperionSplitter s, address payable to) external {
        s.withdrawPending(to);
    }
}

contract ImperionSplitterTest is Test {
    MockEscrow escrow;
    MockFactory factory;
    PotStub pot;
    ImperionSplitter splitter;
    address payable payee = payable(makeAddr("payee"));

    function setUp() public {
        escrow = new MockEscrow();
        factory = new MockFactory(escrow, address(0), address(0));
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        pot = new PotStub(predicted, address(factory));
        splitter = new ImperionSplitter(payee, payable(address(pot)), ILaunchFeeEscrow(address(escrow)), 8000, 2000);
        assertEq(address(splitter), predicted);
    }

    function test_dividesTheSharesExactly() public {
        vm.deal(address(splitter), 1 ether + 1);
        splitter.distribute();
        assertEq(payee.balance, 0.8 ether);
        assertEq(address(pot).balance, 0.2 ether + 1, "the pot takes the rounding dust");
        assertEq(splitter.totalDivided(), 1 ether + 1);
    }

    function testFuzz_partsAlwaysAddUp(uint96 amount) public {
        vm.deal(address(splitter), amount);
        splitter.distribute();
        assertEq(payee.balance + address(pot).balance, amount);
        assertEq(payee.balance, (uint256(amount) * 8000) / 10_000);
    }

    function test_sweepReleasesTheCurveAndClaimsTheEscrow() public {
        MockFixedToken t = new MockFixedToken(address(this), 1e27);
        MockCurve curve = new MockCurve(t, escrow, address(splitter));
        t.transfer(address(curve), 1e26);
        pot.setToken(address(t));
        ILaunchFactory.Launch memory l;
        l.exists = true;
        l.token = address(t);
        l.curve = address(curve);
        l.phase = ILaunchFactory.Phase.Curve;
        factory.set(address(t), l);
        assertEq(splitter.curve(), address(curve));
        vm.deal(address(this), 10 ether);
        curve.buy{value: 10 ether}(10 ether, 0, address(this));
        splitter.sweep();
        assertEq(payee.balance, (0.3 ether * 8000) / 10_000);
        assertEq(address(pot).balance, 0.3 ether - (0.3 ether * 8000) / 10_000);
        // a second sweep with nothing on the curve does not revert
        splitter.sweep();
    }

    function test_aRefusedPartIsPendingAndRetried() public {
        pot.setRefuse(true);
        vm.deal(address(splitter), 1 ether);
        splitter.distribute();
        assertEq(splitter.potPending(), 0.2 ether);
        assertEq(payee.balance, 0.8 ether);
        assertEq(splitter.undivided(), 0);
        pot.setRefuse(false);
        splitter.retry();
        assertEq(address(pot).balance, 0.2 ether);
        assertEq(splitter.potPending(), 0);
    }

    function test_payeeHandOverIsTwoStep() public {
        Refuser next = new Refuser();
        next.set(false);
        vm.prank(makeAddr("x"));
        vm.expectRevert(ImperionSplitter.NotPayee.selector);
        splitter.proposePayee(payable(address(next)));
        vm.prank(payee);
        splitter.proposePayee(payable(address(next)));
        assertEq(splitter.payee(), payee);
        vm.expectRevert(ImperionSplitter.NotProposed.selector);
        splitter.acceptPayee();
        next.accept(splitter);
        assertEq(splitter.payee(), address(next));
        vm.deal(address(splitter), 1 ether);
        splitter.distribute();
        assertEq(address(next).balance, 0.8 ether);
    }

    function test_aRefusingPayeeCollectsItsOwnPending() public {
        Refuser r = new Refuser();
        vm.prank(payee);
        splitter.proposePayee(payable(address(r)));
        r.set(false);
        r.accept(splitter);
        r.set(true);
        vm.deal(address(splitter), 1 ether);
        splitter.distribute();
        assertEq(splitter.payeePendingOf(address(r)), 0.8 ether);
        address payable to = payable(makeAddr("to"));
        r.collect(splitter, to);
        assertEq(to.balance, 0.8 ether);
    }

    function test_constructorRefusesBadWiring() public {
        PotStub other = new PotStub(address(0xBEEF), address(factory));
        vm.expectRevert(ImperionSplitter.PotNotWired.selector);
        new ImperionSplitter(payee, payable(address(other)), ILaunchFeeEscrow(address(escrow)), 8000, 2000);
        vm.expectRevert(ImperionSplitter.BadShares.selector);
        new ImperionSplitter(payee, payable(address(pot)), ILaunchFeeEscrow(address(escrow)), 8000, 3000);
        vm.expectRevert(ImperionSplitter.SameWallet.selector);
        new ImperionSplitter(payable(address(pot)), payable(address(pot)), ILaunchFeeEscrow(address(escrow)), 8000, 2000);
    }

    function test_imperionTokensGoToThePot() public {
        MockFixedToken t = new MockFixedToken(address(this), 1e24);
        pot.setToken(address(t));
        t.transfer(address(splitter), 5e18);
        splitter.claimToken();
        assertEq(t.balanceOf(address(pot)), 5e18);
    }
}
