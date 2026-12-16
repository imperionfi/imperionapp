// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ILaunchFactory} from "../../src/token/ILaunch.sol";
import {MockFixedToken} from "./Mocks.sol";

/// @notice An escrow that keeps an ETH ledger per recipient, like the launch factory's.
contract MockEscrow {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public balanceOfToken;

    function credit(address r) external payable {
        balanceOf[r] += msg.value;
    }

    function creditToken(address r, address t, uint256 a) external {
        MockFixedToken(t).transferFrom(msg.sender, address(this), a);
        balanceOfToken[r][t] += a;
    }

    function claim() external returns (uint256 a) {
        a = balanceOf[msg.sender];
        balanceOf[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: a}("");
        require(ok, "pay");
    }

    function claimToken(address t) external returns (uint256 a) {
        a = balanceOfToken[msg.sender][t];
        balanceOfToken[msg.sender][t] = 0;
        MockFixedToken(t).transfer(msg.sender, a);
    }
}

/// @notice A constant-price curve: sells the token for ETH at `tokensPerEth`, keeps a 3% tax for the fee recipient
///         until swept into the escrow.
contract MockCurve {
    MockFixedToken public token;
    MockEscrow public escrow;
    address public recipient;
    uint256 public tokensPerEth = 1_000_000;
    uint256 public pendingTax;
    uint256 public quoteReserve = 10 ether;
    bool public ready;

    constructor(MockFixedToken t, MockEscrow e, address r) {
        token = t;
        escrow = e;
        recipient = r;
    }

    function setRecipient(address r) external {
        recipient = r;
    }

    function setReady(bool r) external {
        ready = r;
    }

    function readyToGraduate() external view returns (bool) {
        return ready;
    }

    function getReserves() external view returns (uint256, uint256) {
        return (quoteReserve, token.balanceOf(address(this)));
    }

    function buy(uint256 quoteIn, uint256 minOut, address to) external payable returns (uint256 out) {
        require(msg.value == quoteIn, "value");
        uint256 tax = (quoteIn * 300) / 10_000;
        pendingTax += tax;
        out = (quoteIn - tax) * tokensPerEth;
        require(out >= minOut, "min");
        token.transfer(to, out);
    }

    function sweepFees(uint256) external {
        require(msg.sender == recipient, "recipient only");
        require(pendingTax > 0, "nothing");
        uint256 t = pendingTax;
        pendingTax = 0;
        escrow.credit{value: t}(recipient);
    }
}

/// @notice The factory's view of a launch, set by the test.
contract MockFactory {
    MockEscrow public escrow;
    address public poolManager;
    address public memeHook;
    mapping(address => ILaunchFactory.Launch) internal _l;

    constructor(MockEscrow e, address pm, address hook) {
        escrow = e;
        poolManager = pm;
        memeHook = hook;
    }

    function feeEscrow() external view returns (address) {
        return address(escrow);
    }

    function set(address token, ILaunchFactory.Launch memory l) external {
        _l[token] = l;
    }

    function getLaunchedToken(address t) external view returns (ILaunchFactory.Launch memory) {
        return _l[t];
    }
}
