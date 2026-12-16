# Addresses on Robinhood Chain

Chain id 4663, public node `https://rpc.mainnet.chain.robinhood.com`. Every address below was taken from a primary
source and then checked on the live chain. The fork test `contracts/test/fork/MorphoFork.t.sol` repeats the checks on a
copy of the chain, so a wrong address fails a test instead of reaching a user.

## Morpho

| Contract | Address | Source | Checked on chain |
| --- | --- | --- | --- |
| Morpho (lending markets) | `0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010` | docs.morpho.org, contract addresses, Robinhood Chain | 31 KB of code; `isIrmEnabled(adaptive curve)` is true; every market below answers `market(id)` and `idToMarketParams(id)` |
| Adaptive curve rate model | `0x2BD3d5965B26B51814AC95127B2b80dD6CcC0fa1` | same page | `MORPHO()` returns the Morpho address above |
| Oracle factory | `0xB7c16F6F8cF531447Bf27Ca7220f981E79C9cdF2` | same page | listed for reference, not used |

Morpho's first event on Robinhood Chain is in block 286 (its deployment); the rate history starts there.

## Tokens

| Token | Address | Decimals | Checked |
| --- | --- | --- | --- |
| USDG (Global Dollar) | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` | 6 | `symbol()` USDG, `name()` Global Dollar, `decimals()` 6; the loan token of every Morpho USDG market |
| NVDA (Robinhood stock token) | `0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC` | 18 | `symbol()` NVDA, `name()` NVIDIA, Robinhood Token |
| TSLA (Robinhood stock token) | `0x322F0929c4625eD5bAd873c95208D54E1c003b2d` | 18 | `symbol()` TSLA |
| SPY (Robinhood stock token) | `0x117cc2133c37B721F49dE2A7a74833232B3B4C0C` | 18 | `symbol()` SPY |

## Price feeds (Chainlink)

| Feed | Address | Hours | `description()` |
| --- | --- | --- | --- |
| NVDA / USD | `0x321A36e441DfBadA01Aa6f9884F14a344E133D1F` | 24/7 | Robinhood NVDA (24/7) |
| TSLA / USD | `0x39eDf5ef54150A30d2C4F1b982FbB8f93050BC37` | 24/7 | Robinhood TSLA (24/7) |
| SPY / USD | `0x319724394D3A0e3669269846abE664Cd621f9f6A` | 24/5 | RHSPY / USD |
| USDG / USD | `0x61B7e5650328764B076A108EFF5fa7282a1B9aD2` | 24/7 | USDG / USD |

All four answer with 8 decimals. SPY has no 24/7 feed, so its price stands still from Friday's close to Monday's open;
Imperion values SPY margin with a larger haircut while its feed is older than its heartbeat (see DECISIONS.md).

## Morpho markets that lend USDG

Found by reading every `CreateMarket` event Morpho has emitted (block 286 to the head, in spans of at most 10 million
blocks, the node's limit) and keeping the markets whose loan token is USDG's address. A symbol is never trusted: ten
markets lend a token that calls itself USDG and is not; they are left out.

On 13 December 2026: 518 markets lend USDG, 73 of them have borrowers, 442,992,792 USDG supplied and 397,949,026 USDG
borrowed in total. The largest:

| Market id | Collateral | LLTV | Supplied (USDG) | Borrowed (USDG) |
| --- | --- | --- | --- | --- |
| `0xc845da65a020ddca5f132efa8fea79676d8edfdea504226a4c01e7a9e34cddd6` | USDe | 91.5% | 265,708,958 | 238,879,374 |
| `0x919a9b6b94dae7c86620eaf7a08e597aae8a4c3a9e9c7671771fbaf62b6b61c7` | syrupUSDG | 91.5% | 83,497,534 | 75,155,322 |
| `0x93ed7865910b09f5a2e0dbfd4670c2d3bc1da9647f7c68e7975f37f497898cdb` | mGLO | 91.5% | 62,519,906 | 56,324,359 |
| `0x1efd13a2d1dc66a2466e7c25820537028e604791f00454d9c686fdfbf70f404d` | mGLO | 91.5% | 21,495,640 | 19,351,294 |
| `0x0309c02dabf0be02682af1a2bde9a457f4df0f0b6bc889cde3f948e5315e4114` | spUSDG | 91.5% | 6,385,953 | 5,750,584 |
| `0xaa586d26a6fe62d9c0f0948fede6e2130500ac7a655587447e2d4a37e6330589` | wsNET | 62.5% | 778,387 | 488,312 |
| `0x9b4b47cdf7e295341c6c6cdfd3efb9805c4a5b3d580dba0c0c39d3a4232b297b` | SPCX | 62.5% | 723,049 | 540,904 |
| `0x7508bd22c3b5623163666c34ef911c0bc36e36b4fce1a9093b7f22237e9016b0` | QQQ | 77% | 355,286 | 271,729 |
| `0x8b16891f032a93b771347c9cb470a780e6699dd701553d3402aa3cdba6189c3e` | NVDA | 62.5% | 285,523 | 216,109 |
| `0xeb1739b2a69dd22a4285d366a06698a01018b37c24d2994fefe19cc72f313613` | SPY | 77% | 270,715 | 244,144 |

The engine repeats this search on every start and keeps it current (`GET /api/markets`). Run it by hand:

```
cd engine && npx tsx scripts/find-markets.ts
```
