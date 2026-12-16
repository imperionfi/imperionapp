// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @title ImperionPositions
/// @notice The transferable token (ERC-721) of each Imperion swap or cap. The desk that created it (the swaps contract or
///         the caps contract) mints a token when a position opens and burns it when the position ends; whoever holds
///         the token owns the position, its margin and whatever it pays out. Nothing else about a token can be
///         changed by anyone.
contract ImperionPositions is ERC721 {
    address public immutable desk;

    error NotDesk();

    constructor(string memory name_, string memory symbol_) ERC721(name_, symbol_) {
        desk = msg.sender;
    }

    function mint(address to, uint256 id) external {
        if (msg.sender != desk) revert NotDesk();
        _safeMint(to, id);
    }

    function burn(uint256 id) external {
        if (msg.sender != desk) revert NotDesk();
        _burn(id);
    }

    /// @notice Whether `spender` may act for the position: its holder, or approved by the holder.
    function isAuthorized(address spender, uint256 id) external view returns (bool) {
        return _isAuthorized(_ownerOf(id), spender, id);
    }

    /// @notice The holder, or address zero once the position has ended.
    function holderOf(uint256 id) external view returns (address) {
        return _ownerOf(id);
    }
}
