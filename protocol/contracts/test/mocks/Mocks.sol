// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "solmate/src/tokens/ERC20.sol";

/// @notice A token with a fixed supply and a burn(), like the launched token.
contract MockFixedToken is ERC20 {
    constructor(address to, uint256 supply) ERC20("Fixed", "FIX", 18) {
        _mint(to, supply);
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}
