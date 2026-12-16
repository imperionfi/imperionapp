// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice The parts of the launch factory (Pons) the Imperion token is launched from that the token contracts call. Layouts and selectors were checked against the deployed factory on Robinhood Chain (fork tests).
interface ILaunchFeeEscrow {
    function claim() external returns (uint256);
    function claimToken(address token) external returns (uint256);
    function balanceOf(address recipient) external view returns (uint256);
    function balanceOfToken(address recipient, address token) external view returns (uint256);
}

interface ILaunchCurve {
    function token() external view returns (address);
    function readyToGraduate() external view returns (bool);
    /// @dev tradeable reserves, the quote side including its virtual part: the depth a buy faces
    function getReserves() external view returns (uint256 quoteReserve, uint256 tokenReserve);
    function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) external payable returns (uint256 tokensOut);
    function sweepFees(uint256 minBuybackTokensOut) external;
}

interface ILaunchFactory {
    enum Phase {
        Curve,
        Swept,
        PoolCreated,
        Rescued
    }

    struct Launch {
        address token;
        address curve;
        address deployer;
        address creatorFeeRecipient;
        address pairToken;
        uint256 graduationThreshold;
        uint24 poolFee;
        int24 tickSpacing;
        uint16 creatorTaxBps;
        bool buybackEnabled;
        Phase phase;
        uint256 sweptQuote;
        uint256 sweptTokens;
        uint256 sweptAt;
        bool exists;
    }

    struct Socials {
        string twitter;
        string telegram;
        string discord;
        string website;
        string farcaster;
    }

    struct TokenParams {
        string name;
        string symbol;
        string logo;
        string description;
        Socials socials;
        address creatorFeeRecipient;
        uint16 creatorTaxBps;
        bool buybackEnabled;
        bytes32 expectedEconomics;
        bytes32 salt;
    }

    function launchToken(TokenParams calldata params, uint256 launchConfigId, address pairToken, address[] calldata exempt)
        external
        payable
        returns (address token, address curve);
    function launchFee() external view returns (uint256);
    function getLaunchedToken(address token) external view returns (Launch memory);
    function poolManager() external view returns (address);
    function memeHook() external view returns (address);
    function feeEscrow() external view returns (address);
}

interface IBurnable {
    function balanceOf(address who) external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
    function burn(uint256 value) external;
}
