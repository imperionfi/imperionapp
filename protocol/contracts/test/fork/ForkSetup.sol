// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

/// @notice Fork tests run against a copy of Robinhood Chain. RPC_URL picks the node (the public node when unset);
///         RPC_URL="" skips every fork test cleanly. FORK_BLOCK pins a block.
abstract contract ForkSetup is Test {
    function _fork() internal returns (bool) {
        string memory rpc = vm.envOr("RPC_URL", string("https://rpc.mainnet.chain.robinhood.com"));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return false;
        }
        uint256 blk = vm.envOr("FORK_BLOCK", uint256(0));
        if (blk == 0) vm.createSelectFork(rpc);
        else vm.createSelectFork(rpc, blk);
        return true;
    }
}
