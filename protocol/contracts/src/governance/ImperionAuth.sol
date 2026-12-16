// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title ImperionAuth
/// @notice The two roles every Imperion contract shares. The owner is the timelock: every change it makes was queued in
///         public and waited out its delay (48 hours at least). The guardian is a separate wallet that can only make
///         things safer (halt a market, pause new risk) and can lift its own halts; the owner can replace it at any
///         time. Ownership moves in two steps: the owner proposes, the new owner accepts.
abstract contract ImperionAuth {
    address public owner;
    address public pendingOwner;
    address public guardian;

    event OwnershipProposed(address indexed current, address indexed proposed);
    event OwnershipTransferred(address indexed previous, address indexed current);
    event GuardianSet(address indexed previous, address indexed current);

    error NotOwner();
    error NotGuardian();
    error NotPendingOwner();
    error ZeroAddress();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @dev The guardian, or the owner (the timelock can always do what the guardian can).
    modifier onlyGuardian() {
        if (msg.sender != guardian && msg.sender != owner) revert NotGuardian();
        _;
    }

    constructor(address owner_, address guardian_) {
        if (owner_ == address(0)) revert ZeroAddress();
        owner = owner_;
        guardian = guardian_;
        emit OwnershipTransferred(address(0), owner_);
        emit GuardianSet(address(0), guardian_);
    }

    function transferOwnership(address next) external onlyOwner {
        if (next == address(0)) revert ZeroAddress();
        pendingOwner = next;
        emit OwnershipProposed(owner, next);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    /// @notice The owner names the guardian; address zero removes it.
    function setGuardian(address next) external onlyOwner {
        emit GuardianSet(guardian, next);
        guardian = next;
    }
}
