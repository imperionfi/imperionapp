// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Robinhood Chain (4663) addresses Imperion uses. Each one was read from a primary source and checked on the live
///         chain (code present; symbol, decimals, feed description or Morpho's own answers as expected). How:
///         docs/ADDRESSES.md.
library RH {
    uint256 internal constant CHAIN_ID = 4663;

    // Morpho (docs.morpho.org, contract addresses, Robinhood Chain)
    address internal constant MORPHO = 0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010;
    address internal constant ADAPTIVE_CURVE_IRM = 0x2BD3d5965B26B51814AC95127B2b80dD6CcC0fa1;

    // Uniswap v4 (developers.uniswap.org, v4 deployments, Robinhood Chain): the pool the token trades in after its curve
    address internal constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;

    // Tokens
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address internal constant TSLA = 0x322F0929c4625eD5bAd873c95208D54E1c003b2d;
    address internal constant SPY = 0x117cc2133c37B721F49dE2A7a74833232B3B4C0C;

    // Chainlink feeds (Chainlink feed directory for Robinhood Chain mainnet); the stocks' 24/7 feeds where they exist
    address internal constant FEED_USDG_USD = 0x61B7e5650328764B076A108EFF5fa7282a1B9aD2;
    address internal constant FEED_NVDA_247 = 0x321A36e441DfBadA01Aa6f9884F14a344E133D1F;
    address internal constant FEED_TSLA_247 = 0x39eDf5ef54150A30d2C4F1b982FbB8f93050BC37;
    address internal constant FEED_SPY = 0x319724394D3A0e3669269846abE664Cd621f9f6A;

    // The largest Morpho markets lending USDG (found from Morpho's CreateMarket events, sizes 13 December 2026)
    bytes32 internal constant MKT_USDE = 0xc845da65a020ddca5f132efa8fea79676d8edfdea504226a4c01e7a9e34cddd6;
    bytes32 internal constant MKT_SYRUP_USDG = 0x919a9b6b94dae7c86620eaf7a08e597aae8a4c3a9e9c7671771fbaf62b6b61c7;
    bytes32 internal constant MKT_MGLO = 0x93ed7865910b09f5a2e0dbfd4670c2d3bc1da9647f7c68e7975f37f497898cdb;
    bytes32 internal constant MKT_MGLO_2 = 0x1efd13a2d1dc66a2466e7c25820537028e604791f00454d9c686fdfbf70f404d;
    bytes32 internal constant MKT_SPUSDG = 0x0309c02dabf0be02682af1a2bde9a457f4df0f0b6bc889cde3f948e5315e4114;
    bytes32 internal constant MKT_NVDA = 0x8b16891f032a93b771347c9cb470a780e6699dd701553d3402aa3cdba6189c3e;
    bytes32 internal constant MKT_SPY = 0xeb1739b2a69dd22a4285d366a06698a01018b37c24d2994fefe19cc72f313613;
}
