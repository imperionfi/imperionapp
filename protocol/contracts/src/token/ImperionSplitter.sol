// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ILaunchCurve, ILaunchFactory, ILaunchFeeEscrow, IBurnable} from "./ILaunch.sol";

interface IPotView {
    function splitter() external view returns (address);
    function factory() external view returns (address);
    function token() external view returns (address);
}

/// @title ImperionSplitter
/// @notice Receives the Imperion token's trading tax (ETH) and divides every amount two ways, by shares fixed at
///         deployment: the payee wallet, and the burn pot. Shares and the pot never change. The payee can hand its
///         share to another address in two steps (propose, then the new address accepts); nobody else can change
///         anything.
///
///         The launch factory never pushes the tax: it collects on the token's curve until released into the
///         factory's escrow, which keeps a ledger per recipient. `sweep` releases what is on the curve (while it is
///         still trading there), claims from the escrow and divides; `claim` does the escrow part only; `distribute`
///         divides ETH that arrived directly. Anyone may call all three.
///
///         Rounding: the payee's part is rounded down and the pot gets the rest, so the parts always add up to the
///         amount divided. A destination that refuses its ETH is recorded as pending and never holds up the other;
///         `retry` delivers pending amounts later. Imperion tokens that end up here (an escrow credit in the token
///         itself) are passed to the pot by `claimToken`, which burns them.
contract ImperionSplitter {
    uint16 public constant BPS = 10_000;
    /// @dev a wallet can carry code: a capped push keeps such code from failing the division for everyone
    uint256 internal constant PUSH_GAS = 50_000;

    address payable public payee;
    address payable public proposedPayee;
    address payable public immutable burnPot;
    ILaunchFeeEscrow public immutable escrow;
    uint16 public immutable payeeBps;
    uint16 public immutable potBps;

    uint256 public payeePending; // across every wallet that has been the payee
    mapping(address => uint256) public payeePendingOf;
    uint256 public potPending;

    uint256 public totalDivided;
    uint256 public totalToPayee;
    uint256 public totalToPot;

    uint256 private _locked = 1;

    event Divided(uint256 amount, uint256 toPayee, uint256 toPot, bool payeePaid, bool potPaid);
    event PendingPaid(address indexed to, uint256 amount);
    event TokensToPot(uint256 amount);
    event PayeeProposed(address indexed current, address indexed proposed);
    event PayeeProposalCancelled(address indexed current, address indexed proposed);
    event PayeeChanged(address indexed previous, address indexed current);

    error ZeroAddress();
    error SameWallet();
    error BadShares();
    error PotNotWired();
    error WrongEscrow();
    error NotPayee();
    error NotProposed();
    error NothingPending();
    error NothingProposed();
    error PayFailed();
    error Reentered();
    error TransferFailed();

    modifier nonReentrant() {
        if (_locked != 1) revert Reentered();
        _locked = 2;
        _;
        _locked = 1;
    }

    /// @dev The pot is deployed first, already pointing at this contract's address (predicted from the deployer's
    ///      nonce). If it is missing or points elsewhere, this constructor fails: the tax can never be aimed at a
    ///      splitter whose pot does not know it.
    constructor(address payable payee_, address payable burnPot_, ILaunchFeeEscrow escrow_, uint16 payeeBps_, uint16 potBps_) {
        if (payee_ == address(0) || burnPot_ == address(0) || address(escrow_) == address(0)) revert ZeroAddress();
        if (payee_ == burnPot_ || payee_ == address(this) || payee_ == address(escrow_)) revert SameWallet();
        if (payeeBps_ == 0 || potBps_ == 0 || uint256(payeeBps_) + potBps_ != BPS) revert BadShares();
        if (burnPot_.code.length == 0 || IPotView(burnPot_).splitter() != address(this)) revert PotNotWired();
        if (ILaunchFactory(IPotView(burnPot_).factory()).feeEscrow() != address(escrow_)) revert WrongEscrow();
        payee = payee_;
        burnPot = burnPot_;
        escrow = escrow_;
        payeeBps = payeeBps_;
        potBps = potBps_;
    }

    receive() external payable {}

    /// @notice Release the tax still on the curve into the escrow (best effort), claim the escrow, divide.
    function sweep() external nonReentrant returns (uint256 amount) {
        address c = curve();
        if (c != address(0)) {
            // only the fee recipient can release a curve's tax; buyback is off, so the release swaps nothing and
            // its zero minimum cannot be sandwiched. It reverts when there is nothing to release, which is fine.
            try ILaunchCurve(c).sweepFees(0) {} catch {}
        }
        if (escrow.balanceOf(address(this)) > 0) escrow.claim();
        amount = _divide();
    }

    function claim() external nonReentrant returns (uint256 amount) {
        if (escrow.balanceOf(address(this)) > 0) escrow.claim();
        amount = _divide();
    }

    function distribute() external nonReentrant returns (uint256 amount) {
        amount = _divide();
    }

    /// @notice Imperion tokens credited here by the escrow, or sent here, go to the pot and are burned there.
    function claimToken() external nonReentrant returns (uint256 amount) {
        address t = IPotView(burnPot).token();
        if (t == address(0)) return 0;
        if (escrow.balanceOfToken(address(this), t) > 0) escrow.claimToken(t);
        amount = IBurnable(t).balanceOf(address(this));
        if (amount == 0) return 0;
        if (!IBurnable(t).transfer(burnPot, amount)) revert TransferFailed();
        emit TokensToPot(amount);
    }

    /// @notice The token's curve while its tax can still be released from it; zero before launch and after it moves
    ///         to its pool.
    function curve() public view returns (address) {
        address t = IPotView(burnPot).token();
        if (t == address(0)) return address(0);
        try ILaunchFactory(IPotView(burnPot).factory()).getLaunchedToken(t) returns (ILaunchFactory.Launch memory l) {
            if (l.exists && l.phase == ILaunchFactory.Phase.Curve) return l.curve;
        } catch {}
        return address(0);
    }

    /// @notice ETH here that has not been divided yet.
    function undivided() public view returns (uint256) {
        return address(this).balance - payeePending - potPending;
    }

    /// @notice Pay out what was refused before: the current payee's pending part, and the pot's.
    function retry() external nonReentrant {
        address payable p = payee;
        uint256 a = payeePendingOf[p];
        if (a > 0) {
            payeePendingOf[p] = 0;
            payeePending -= a;
            if (_push(p, a)) {
                emit PendingPaid(p, a);
            } else {
                payeePendingOf[p] = a;
                payeePending += a;
            }
        }
        uint256 b = potPending;
        if (b > 0) {
            potPending = 0;
            (bool ok,) = burnPot.call{value: b}("");
            if (ok) emit PendingPaid(burnPot, b);
            else potPending = b;
        }
    }

    /// @notice A wallet that is or was the payee collects a part of its own that it refused, to an address it
    ///         chooses. Only the payee's parts can leave this way, never the pot's.
    function withdrawPending(address payable to) external nonReentrant {
        uint256 a = payeePendingOf[msg.sender];
        if (a == 0) revert NothingPending();
        if (to == address(0)) revert ZeroAddress();
        payeePendingOf[msg.sender] = 0;
        payeePending -= a;
        (bool ok,) = to.call{value: a}("");
        if (!ok) revert PayFailed();
        emit PendingPaid(to, a);
    }

    function proposePayee(address payable next) external nonReentrant {
        address payable p = payee;
        if (msg.sender != p) revert NotPayee();
        if (next == address(0)) revert ZeroAddress();
        if (next == p || next == burnPot || next == address(this) || next == address(escrow)) revert SameWallet();
        proposedPayee = next;
        emit PayeeProposed(p, next);
    }

    function cancelProposal() external nonReentrant {
        if (msg.sender != payee) revert NotPayee();
        address payable p = proposedPayee;
        if (p == address(0)) revert NothingProposed();
        proposedPayee = payable(address(0));
        emit PayeeProposalCancelled(payee, p);
    }

    /// @notice The proposed address accepts; every division from now on pays it. What was divided before stays with
    ///         the wallet it was divided for.
    function acceptPayee() external nonReentrant {
        address payable p = proposedPayee;
        if (p == address(0)) revert NothingProposed();
        if (msg.sender != p) revert NotProposed();
        emit PayeeChanged(payee, p);
        payee = p;
        proposedPayee = payable(address(0));
    }

    function _push(address to, uint256 value) internal returns (bool ok) {
        uint256 g = PUSH_GAS;
        assembly ("memory-safe") {
            ok := call(g, to, value, 0, 0, 0, 0)
        }
    }

    function _divide() internal returns (uint256 amount) {
        amount = undivided();
        if (amount == 0) return 0;
        uint256 toPayee = (amount * payeeBps) / BPS;
        uint256 toPot = amount - toPayee;
        totalDivided += amount;
        totalToPayee += toPayee;
        totalToPot += toPot;
        bool potOk = true;
        if (toPot > 0) {
            (potOk,) = burnPot.call{value: toPot}("");
            if (!potOk) potPending += toPot;
        }
        bool payeeOk = true;
        if (toPayee > 0) {
            address payable p = payee;
            payeeOk = _push(p, toPayee);
            if (!payeeOk) {
                payeePending += toPayee;
                payeePendingOf[p] += toPayee;
            }
        }
        emit Divided(amount, toPayee, toPot, payeeOk, potOk);
    }
}
