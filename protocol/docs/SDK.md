# SDK (`imperion-sdk`)

TypeScript, ESM, one dependency (viem). Everything Imperion's site, engine and MCP server use: the engine's routes as
typed calls, direct reads of Morpho from the chain, Imperion's arithmetic in exact integers (the same numbers the
contracts compute, checked by shared test vectors), the contract ABIs, and unsigned transactions for every action.

```ts
import { Imperion, formatRate, parseUsdg } from "imperion-sdk";

const imperion = new Imperion({ engineUrl: "https://<engine host>/api" });
const board = await imperion.board();
const quote = await imperion.quoteLock({ market: board.rows[0].id, term: 30, wallet: "0x..." });
const txs = await imperion.prepareLock({ pool: imperion.poolId(board.rows[0].id as `0x${string}`, "borrow", 30),
  notional: BigInt(quote.notional as string), margin: parseUsdg("3000"), maxFee: BigInt(quote.fee as string) * 2n,
  limitRate: BigInt(quote.lockedRate as string) + 10n ** 15n, wallet: "0x...", autoRoll: true });
// send each tx with the user's wallet, in order: { chainId: 4663, to, data, value }
```

Units: USDG amounts are `bigint` raw units (6 decimals); rates and indices are WAD `bigint` (1e18 = 100% a year).
Engine responses carry them as decimal strings. Never pass a float: use `parseUsdg("1000.50")` and `parseRate("4.25")`.

## `new Imperion(options)`

| Option | |
| --- | --- |
| `engineUrl` | the engine's API root (`https://<host>/api`); needed for everything that reads the engine |
| `rpcUrl` | a Robinhood Chain node for direct reads (the public node when absent) |
| `client` | a viem `PublicClient` instead of `rpcUrl` |
| `fetch` | a fetch implementation (tests, server rendering) |
| `contracts` | Imperion's addresses; read from the engine's `/api/contracts` when absent |

Engine errors throw `EngineError` with the HTTP `status` and the engine's message.

## Engine reads (one per route, see API.md)

| Call | Route |
| --- | --- |
| `board()` | `GET /api/board` |
| `markets(all?)` | `GET /api/markets` |
| `market(id)` | `GET /api/markets/:id` |
| `history(id, { bucket, from, to })` | `GET /api/markets/:id/history` |
| `curve(market)` | `GET /api/curve` |
| `curveHistory(pool, { from, to })` | `GET /api/curve/history` |
| `pools()` | `GET /api/pools` |
| `lookback(market, { days, notional })` | `GET /api/lookback` |
| `walletLoans(wallet)` | `GET /api/wallet/:address/loans` |
| `walletPositions(wallet)` | `GET /api/wallet/:address/positions` |
| `position(id)` | `GET /api/positions/:id` |
| `cap(id)` | `GET /api/caps/:id` |
| `quoteLock({ market, term, wallet \| notional })` | `GET /api/quote/lock` |
| `quoteEarn({ market, term, amount })` | `GET /api/quote/earn` |
| `quoteCap({ market, term, notional, strike })` | `GET /api/quote/cap` |
| `vaults()`, `vault(address)`, `vaultHistory(address, from)` | `GET /api/vaults...` |
| `burns()` | `GET /api/burns` |
| `health()`, `uptime(hours)`, `keepers()` | `GET /api/health`, `/api/uptime`, `/api/keepers` |
| `contracts()` | `GET /api/contracts` (cached) |

`term` is 7, 30, 90 or 180 (days) or the same in seconds; any other term throws a `RangeError` before anything is
asked of the engine.

## Direct chain reads (no engine)

- `imperion.readRate(marketId)` / `readRate(client, marketId)`: a market's real rate now: Morpho's state with interest
  accrued to the block, both indices, borrow and supply rate now, utilization.
- `imperion.readLoans(wallet, markets)` / `readLoans(client, wallet, markets)`: a wallet's loans (debt now, collateral,
  rate now) on the given markets.
- `readParams(client, marketId)`: a market's parameters from Morpho.

## Unsigned transactions

Each returns `Tx[]` (`{ chainId: 4663, to, data, value, description }`) to send in order; an approval comes first only
when the wallet's allowance is short.

| Call | Does |
| --- | --- |
| `prepareLock({ pool, notional, margin, maxFee, limitRate, wallet, autoRoll?, rollLimit?, lossLimit?, deadline? })` | lock a Morpho loan's rate (payer swap on the borrow rate, linked to the wallet's loan) |
| `prepareFixedLoan({ market, collateral, borrow, term?, wallet, borrowOnly? })` | a fixed-rate loan in one step (see below): returns the loan's figures and its ordered `calls` |
| `prepareSwap({ ...same, payFixed, linkLoan? })` | any swap, either direction |
| `prepareEarn({ pool, amount, minRate, wallet, autoRoll?, rollLimit? })` | one deposit into Morpho with its rate locked |
| `prepareCap({ pool, notional, strike, maxCost, wallet })` | buy a rate cap |
| `prepareOrder({ pool, kind (0 swap, 1 earn), payFixed, notional, margin, maxFee, limitRate, tip, expiry, wallet, ... })` | a limit order |
| `prepareCancelOrder(id)` | cancel it |
| `prepareClose(id, limitRate, to)` | close at the market (an earn position's early exit) |
| `prepareSettle(id)` | settle from maturity (anyone) |
| `prepareAddMargin(id, amount, wallet, token?)`, `prepareWithdrawMargin(id, amount, to, token?)` | margin in and out (USDG or a stock token) |
| `prepareSettings(id, autoRoll, rollLimit, lossLimit)` | renewal and loss limit |
| `prepareClaim(to, token?)`, `prepareClaimCap(to)` | claim what settlements, stops, liquidations and caps credited |
| `prepareVaultDeposit(vault, amount, wallet)`, `prepareVaultRedeem(vault, shares, wallet)` | liquidity vaults |

### A fixed-rate loan in one step

`imperion.prepareFixedLoan({ market, collateral, borrow, term?, wallet, borrowOnly?, margin?, maxRate?, autoRoll?,
deadline? })` returns everything a wallet needs to post collateral on Morpho, borrow USDG and lock the rate of exactly
that amount for the term. No new contract is involved: the calls go to Morpho and to Imperion's swaps contract.

```ts
const loan = await imperion.prepareFixedLoan({
  market,                         // a Morpho USDG market id
  collateral: 10n * 10n ** 18n,   // 10 NVDA to post now (0n when enough is already posted)
  borrow: parseUsdg("500"),       // the lock covers exactly this
  term: 30,                       // 7, 30, 90 or 180 days
  wallet,
});
loan.calls;   // [{ step, chainId, to, data, value, description }], in order
loan.ltv;     // the loan to value once the calls have run, WAD
loan.lock;    // { available, reason, pool, rate, maxRate, fee, margin, cost }
```

`calls` come in this order, each tagged with its `step`: `approve` (the collateral for Morpho, only when the allowance
is short), `supplyCollateral`, `borrow`, `approve` (USDG for Imperion, only when short), `lock`. Send them as one batch
with EIP-5792 `wallet_sendCalls` (check `wallet_getCapabilities` first), or one after another in the same order.

Sent one after another, each call needs its own gas limit, worked out only once the call before it has landed (the
lock cannot be estimated before the borrow exists). `imperion.gasFor(call, wallet)` does that: it estimates the call
against the chain as it is and gives the estimate room with `gasWithRoom` (a quarter more, plus 60,000). The room
matters. A call through Imperion costs less in the very second Morpho last accrued the market than it does a second
later, and more again in the block where the rate oracle writes its next observation, so a bare estimate can run out
of gas with no revert reason. Gas a call does not use is not paid for.

```ts
for (const call of loan.calls) {
  const hash = await walletClient.sendTransaction({ to: call.to, data: call.data, value: call.value, gas: await imperion.gasFor(call, wallet) });
  await publicClient.waitForTransactionReceipt({ hash });
}
```

What it checks before it builds a call, each a `RangeError`:

- **Loan to value.** The wallet's whole debt on the market after the borrow must sit at or under the safe LTV, which
  is four fifths of the market's liquidation LTV (`SAFE_LTV_SHARE`). The answer carries `ltv`, `safeLtv`, `lltv` and
  `safeBorrow`. Debt already owed counts, with its interest accrued to the block.
- **Liquidity.** The market must be able to lend the amount.
- **Balances.** The wallet must hold the collateral, and after the borrow enough USDG for the lock's margin and fee
  (both are paid in USDG, out of what was just borrowed).

The lock is the engine's real quote for the amount and term. When there is none (Imperion has no pool for the market, or
the pool has no liquidity) the answer has `fixed: false`, `lock.available: false` with `lock.reason`, and `calls` is
empty. A rate is never estimated. Pass `borrowOnly: true` to get the Morpho calls alone (`approve`, `supplyCollateral`,
`borrow`) and borrow at the floating rate; the loan can be locked later with `prepareLock`.

`imperion.readLoanMarket(market, wallet?)` reads what that starts from in one go: the market's parameters, its oracle
price, the USDG it can lend, and the wallet's posted collateral, debt and balances.

`imperion.poolId(market, side, term)` / `poolId(market, side, term)` gives a pool's id (`keccak256(abi.encode(market,
side, term))`).

## Arithmetic (exact, matches the contracts)

- Morpho: `marketId`, `accrue`, `borrowIndex`, `supplyIndex`, `utilization`, `supplyRate`, `perYear`, `debtOf`,
  `depositOf`, `realizedRate`, `wTaylorCompounded`, `toSharesDown/Up`, `toAssetsDown/Up`.
- The average Imperion prices against: `timeAveragedRate(observations, now, indexNow, window?)`, `DEFAULT_WINDOW`.
- A loan's health, as Morpho rounds it: `collateralValue`, `maxBorrow`, `safeLtv`, `safeBorrow`, `ltvOf`,
  `collateralFor`, `dropToLiquidation`, `withSlip`, `ORACLE_PRICE_SCALE`, `SAFE_LTV_SHARE`.
- Terms and margin: `TERM_DAYS` (7, 30, 90, 180), `TERMS` (the same in seconds), `termDays` (checks a term), `SIDE`,
  `poolId`, `initialMargin`, `maintenanceMargin`, `feeFor`, `interestFor`, `earnAtEnd`, `DEFAULT_RULES`.
- Caps: `capRate`, `capPrice`, `capPayout`, `CAP_BAND`, `DEFAULT_CAP_VOL`, and the pieces `cdf`, `pdf`, `expNeg`,
  `averageSpread`, `callOnAverage`.
- Text: `formatUsdg`, `parseUsdg`, `formatRate`, `parseRate`, `formatFixed`, `parseFixed`.
- Addresses: `normalizeAddress`, `sameAddress` (case-insensitive), `isAddress`.

## Constants and ABIs

`CHAIN_ID` (4663), `robinhoodChain` (a viem chain), `ADD_CHAIN_PARAMS` (for `wallet_addEthereumChain`), `PUBLIC_RPC`,
`EXPLORER`, `MORPHO` (Morpho's address and its rate model), `MORPHO_FIRST_BLOCK`, `USDG`, `USDG_DECIMALS`,
`MARGIN_TOKENS` (NVDA, TSLA, SPY with their feeds), `FEED_USDG_USD`. ABIs: `MorphoAbi`, `MorphoOracleAbi`, `IrmAbi`, `Erc20Abi`,
`FeedAbi`, and every Imperion contract's (`RateOracleAbi`, `RatePoolsAbi`, `ImperionSwapsAbi`, `ImperionPositionsAbi`,
`MarginAssetsAbi`, `ImperionLensAbi`, `ImperionCapsAbi`, `ImperionOrdersAbi`, `ImperionRateFeedAbi`, `ImperionVaultAbi`,
`ImperionTimelockAbi`, `ImperionSplitterAbi`, `ImperionBurnPotAbi`, all in `IMPERION_ABIS`), generated from the Foundry build by
`scripts/sync-abis.mjs`.
