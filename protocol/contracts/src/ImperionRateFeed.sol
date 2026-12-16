// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {RatePools} from "./RatePools.sol";

/// @title ImperionRateFeed
/// @notice One pool's expected rate as an on-chain feed, in Chainlink's AggregatorV3 shape, so any contract on Robinhood
///         Chain can read what the market expects Morpho's rate to average over the term. The answer is the pool's
///         mid: the time-averaged rate moved by the pool's imbalance (what fixed-rate traders are willing to pay), a
///         yearly rate with 18 decimals (5% = 5e16). It is computed in the block it is read, so `updatedAt` is that
///         block's time and there is no history to ask for. While the pool cannot quote (the average does not cover
///         enough time yet, or it has no liquidity) reading it reverts, so a consumer never acts on a number that is
///         not a price.
contract ImperionRateFeed {
    RatePools public immutable pools;
    bytes32 public immutable pool;
    string public description;
    uint8 public constant decimals = 18;
    uint256 public constant version = 1;

    error NotReady();
    error NoHistory();

    constructor(RatePools pools_, bytes32 pool_, string memory description_) {
        pools = pools_;
        pool = pool_;
        pools_.info(pool_); // reverts for a pool that does not exist
        description = description_;
    }

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        (uint256 rate, bool ready) = pools.mid(pool);
        if (!ready) revert NotReady();
        roundId = uint80(block.timestamp);
        return (roundId, int256(rate), block.timestamp, block.timestamp, roundId);
    }

    function latestAnswer() external view returns (int256) {
        (uint256 rate, bool ready) = pools.mid(pool);
        if (!ready) revert NotReady();
        return int256(rate);
    }

    function getRoundData(uint80) external pure returns (uint80, int256, uint256, uint256, uint80) {
        revert NoHistory();
    }
}
