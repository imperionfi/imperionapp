// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IAcceptOwnership {
    function acceptOwnership() external;
}

/// @title ImperionTimelock
/// @notice Owns every Imperion contract, so every rule change waits at least 48 hours in public. The admin queues a call
///         with an eta at least `delay` (48 hours to 30 days) in the future; after the eta, and before it expires, the
///         admin executes it. Anyone can read what is queued and when it can run. The delay itself, and the admin,
///         change only through calls queued here. The bounds of every rule are fixed in the contracts it owns, so not
///         even a queued call can set a fee or a margin outside them, and no contract can be upgraded.
contract ImperionTimelock {
    uint256 public constant MIN_DELAY = 48 hours;
    uint256 public constant MAX_DELAY = 30 days;
    /// @notice How long after its eta a queued call can still be executed.
    uint256 public constant GRACE = 14 days;

    address public admin;
    address public pendingAdmin;
    uint256 public delay;
    /// @notice eta of every queued call by id; zero when not queued.
    mapping(bytes32 id => uint256 eta) public queued;

    event Queued(bytes32 indexed id, address indexed target, uint256 value, bytes data, uint256 eta);
    event Cancelled(bytes32 indexed id);
    event Executed(bytes32 indexed id, address indexed target, uint256 value, bytes data);
    event DelaySet(uint256 delay);
    event AdminProposed(address indexed admin);
    event AdminSet(address indexed admin);
    event OwnershipAccepted(address indexed target);

    error NotAdmin();
    error NotSelf();
    error NotPendingAdmin();
    error BadDelay();
    error EtaTooSoon();
    error NotQueued();
    error NotReady();
    error Expired();
    error CallFailed(bytes reason);
    error ZeroAddress();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlySelf() {
        if (msg.sender != address(this)) revert NotSelf();
        _;
    }

    constructor(address admin_, uint256 delay_) {
        if (admin_ == address(0)) revert ZeroAddress();
        if (delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadDelay();
        admin = admin_;
        delay = delay_;
        emit AdminSet(admin_);
        emit DelaySet(delay_);
    }

    receive() external payable {}

    function idOf(address target, uint256 value, bytes calldata data, uint256 eta) public pure returns (bytes32) {
        return keccak256(abi.encode(target, value, data, eta));
    }

    function queue(address target, uint256 value, bytes calldata data, uint256 eta)
        external
        onlyAdmin
        returns (bytes32 id)
    {
        if (eta < block.timestamp + delay) revert EtaTooSoon();
        id = idOf(target, value, data, eta);
        queued[id] = eta;
        emit Queued(id, target, value, data, eta);
    }

    function cancel(bytes32 id) external onlyAdmin {
        if (queued[id] == 0) revert NotQueued();
        delete queued[id];
        emit Cancelled(id);
    }

    function execute(address target, uint256 value, bytes calldata data, uint256 eta)
        external
        payable
        onlyAdmin
        returns (bytes memory result)
    {
        bytes32 id = idOf(target, value, data, eta);
        if (queued[id] == 0) revert NotQueued();
        if (block.timestamp < eta) revert NotReady();
        if (block.timestamp > eta + GRACE) revert Expired();
        delete queued[id];
        bool ok;
        (ok, result) = target.call{value: value}(data);
        if (!ok) revert CallFailed(result);
        emit Executed(id, target, value, data);
    }

    /// @notice The admin accepts ownership of contracts that were handed to this timelock, without waiting: taking
    ///         ownership can only put a contract under the delay, never take it out from under it.
    function acceptOwnershipOf(address[] calldata targets) external onlyAdmin {
        for (uint256 i; i < targets.length; i++) {
            IAcceptOwnership(targets[i]).acceptOwnership();
            emit OwnershipAccepted(targets[i]);
        }
    }

    /// @notice Only through a queued call.
    function setDelay(uint256 delay_) external onlySelf {
        if (delay_ < MIN_DELAY || delay_ > MAX_DELAY) revert BadDelay();
        delay = delay_;
        emit DelaySet(delay_);
    }

    /// @notice Only through a queued call: names the next admin, who must accept.
    function setPendingAdmin(address next) external onlySelf {
        if (next == address(0)) revert ZeroAddress();
        pendingAdmin = next;
        emit AdminProposed(next);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert NotPendingAdmin();
        admin = msg.sender;
        pendingAdmin = address(0);
        emit AdminSet(msg.sender);
    }
}
