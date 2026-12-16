// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {ImperionSwaps} from "./ImperionSwaps.sol";
import {RatePools} from "./RatePools.sol";

/// @title ImperionOrders
/// @notice Limit orders: lock (or earn) only when the rate reaches your number. An order holds its USDG here: the
///         margin, the most fee it accepts, and a tip for whoever executes it. Anyone may execute an order once the
///         pool's rate for it is at or better than the limit; Imperion's keeper checks every order each block. The swap is
///         opened for the order's owner exactly as if the owner had opened it, at that block's rate; what the fee did
///         not use comes back to the owner. The owner cancels any time before. Nothing here has an owner or settings.
contract ImperionOrders is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant SWAP = 0;
    uint8 public constant EARN = 1;

    struct Order {
        address owner;
        uint8 kind;
        bool payFixed;
        bool linkLoan;
        bool autoRoll;
        uint40 expiry;
        bytes32 pool;
        uint256 notional; // swaps; for an earn order, the amount
        uint256 margin;
        uint256 maxFee;
        uint256 limitRate; // the most a payer pays, the least a receiver (or earner) receives
        uint256 rollLimit;
        uint256 lossLimit;
        uint256 tip;
    }

    ImperionSwaps public immutable swaps;
    RatePools public immutable pools;
    IERC20 public immutable usdg;
    uint256 public nextId = 1;
    mapping(uint256 => Order) internal _orders;

    event Placed(uint256 indexed id, address indexed owner, bytes32 indexed pool, uint8 kind, bool payFixed, uint256 notional, uint256 limitRate, uint256 expiry);
    event Executed(uint256 indexed id, uint256 indexed positionId, address executor, uint256 rate, uint256 tip);
    event Cancelled(uint256 indexed id);

    error NotOwner();
    error NoOrder();
    error Expired();
    error NotYet(uint256 rate);
    error FeeTooHigh(uint256 fee);
    error BadOrder();

    constructor(ImperionSwaps swaps_) {
        swaps = swaps_;
        pools = swaps_.pools();
        usdg = swaps_.usdg();
        usdg.forceApprove(address(swaps_), type(uint256).max);
    }

    /// @notice Places an order; its USDG (margin or amount, the most fee and the tip) is held here until it runs or
    ///         is cancelled.
    function place(Order calldata o) external nonReentrant returns (uint256 id) {
        if (o.expiry <= block.timestamp || o.notional == 0 || o.kind > EARN) revert BadOrder();
        if (o.kind == EARN && (o.payFixed || o.linkLoan || o.margin != 0)) revert BadOrder();
        uint256 hold = (o.kind == EARN ? o.notional : o.margin + o.maxFee) + o.tip;
        usdg.safeTransferFrom(msg.sender, address(this), hold);
        id = nextId++;
        Order storage s = _orders[id];
        s.owner = msg.sender;
        s.kind = o.kind;
        s.payFixed = o.payFixed;
        s.linkLoan = o.linkLoan;
        s.autoRoll = o.autoRoll;
        s.expiry = o.expiry;
        s.pool = o.pool;
        s.notional = o.notional;
        s.margin = o.margin;
        s.maxFee = o.kind == EARN ? 0 : o.maxFee;
        s.limitRate = o.limitRate;
        s.rollLimit = o.rollLimit;
        s.lossLimit = o.lossLimit;
        s.tip = o.tip;
        emit Placed(id, msg.sender, o.pool, o.kind, o.payFixed, o.notional, o.limitRate, o.expiry);
    }

    function order(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    /// @notice Whether an order would run now, and the rate it would get.
    function ready(uint256 id) public view returns (bool ok, uint256 rate) {
        Order storage o = _orders[id];
        if (o.owner == address(0) || block.timestamp > o.expiry) return (false, 0);
        uint256 fee;
        bool pay = o.kind == SWAP && o.payFixed;
        uint256 n = o.notional;
        if (o.kind == EARN) {
            (,, uint32 term,) = pools.info(o.pool);
            n -= pools.feeFor(o.pool, o.notional, term);
        }
        try pools.quote(o.pool, pay, n) returns (uint256 r, uint256 f) {
            (rate, fee) = (r, f);
        } catch {
            return (false, 0);
        }
        if (o.kind == SWAP && fee > o.maxFee) return (false, rate);
        ok = pay ? rate <= o.limitRate : rate >= o.limitRate;
    }

    /// @notice Runs an order whose limit is reached; the caller gets the tip.
    function execute(uint256 id) external nonReentrant returns (uint256 positionId) {
        Order memory o = _orders[id];
        if (o.owner == address(0)) revert NoOrder();
        if (block.timestamp > o.expiry) revert Expired();
        delete _orders[id];
        uint256 before = usdg.balanceOf(address(this));
        uint256 rate;
        if (o.kind == EARN) {
            positionId = swaps.openEarn(ImperionSwaps.EarnParams(o.pool, o.notional, o.limitRate, o.autoRoll, o.rollLimit, o.owner, block.timestamp));
        } else {
            (uint256 r, uint256 fee) = pools.quote(o.pool, o.payFixed, o.notional);
            if (fee > o.maxFee) revert FeeTooHigh(fee);
            positionId = swaps.open(
                ImperionSwaps.OpenParams(o.pool, o.payFixed, o.notional, o.margin, o.limitRate, o.lossLimit, o.autoRoll, o.rollLimit, o.linkLoan, o.owner, block.timestamp)
            );
            rate = r;
        }
        if (rate == 0) rate = swaps.position(positionId).rate;
        uint256 spent = before - usdg.balanceOf(address(this));
        uint256 held = (o.kind == EARN ? o.notional : o.margin + o.maxFee);
        if (held > spent) usdg.safeTransfer(o.owner, held - spent);
        if (o.tip > 0) usdg.safeTransfer(msg.sender, o.tip);
        emit Executed(id, positionId, msg.sender, rate, o.tip);
    }

    function cancel(uint256 id) external nonReentrant {
        Order memory o = _orders[id];
        if (o.owner == address(0)) revert NoOrder();
        if (msg.sender != o.owner) revert NotOwner();
        delete _orders[id];
        usdg.safeTransfer(o.owner, (o.kind == EARN ? o.notional : o.margin + o.maxFee) + o.tip);
        emit Cancelled(id);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }
}
