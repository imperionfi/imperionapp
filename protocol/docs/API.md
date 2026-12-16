# Engine API

The engine is a read-only JSON API over HTTP, plus one event stream. Every route is `GET`, open to any origin, and
answers from memory or SQLite (nothing waits on the chain). Amounts are decimal strings of raw units: USDG has 6
decimals, rates and indices are WAD (1e18 = 100% a year, or an index of 1.0). Addresses and ids are lowercase.

Rate limit: 600 requests a minute per visitor, by the first address in `x-forwarded-for`. A request without that header
(a site's own server rendering) is not counted. Over the limit: `429 {"error":"slow down"}`. Unknown routes and unknown
ids answer `404 {"error":"not found"}`; bad parameters `400 {"error": "..."}`.

The SDK wraps every route (see SDK.md); a site can call the SDK or the routes directly.

## What each part of the site reads

| Page | Engine routes | SDK |
| --- | --- | --- |
| Home, rate board | `/api/board`, `/api/curve?market=`, `/api/stream` | `board()`, `curve()` |
| A market | `/api/markets/:id`, `/api/markets/:id/history`, `/api/curve`, `/api/lookback` | `market()`, `history()`, `curve()`, `lookback()` |
| Lock your rate | `/api/wallet/:address/loans`, `/api/quote/lock`, `/api/lookback` | `walletLoans()`, `quoteLock()`, `prepareLock()` |
| Earn a fixed rate | `/api/quote/earn` | `quoteEarn()`, `prepareEarn()` |
| Rate caps | `/api/quote/cap` | `quoteCap()`, `prepareCap()` |
| Limit orders | `/api/wallet/:address/positions` (orders) | `prepareOrder()`, `prepareCancelOrder()` |
| Portfolio | `/api/wallet/:address/positions`, `/api/positions/:id`, `/api/caps/:id` | `walletPositions()`, `position()`, `prepareClose()`, `prepareSettings()`, `prepareAddMargin()`, `prepareWithdrawMargin()`, `prepareClaim()`, `prepareClaimCap()` |
| The curve | `/api/curve`, `/api/curve/history`, `/api/pools` | `curve()`, `curveHistory()`, `pools()` |
| Liquidity | `/api/vaults`, `/api/vaults/:address`, `/api/vaults/:address/history` | `vaults()`, `vault()`, `prepareVaultDeposit()`, `prepareVaultRedeem()` |
| Token | `/api/burns` | `burns()` |
| Status | `/api/health`, `/api/uptime`, `/api/keepers` | `health()`, `uptime()`, `keepers()` |
| Contracts | `/api/contracts` | `contracts()` |

Until Imperion's contracts are deployed, every route still answers: the board, markets, history, loans and lookback are
real Morpho data; quotes say `available: false` with a reason (and a clearly labelled `model` where one makes sense);
the curve, pools, positions, vaults and burns say `deployed: false` or return empty lists. A site shows those as empty
states, never as made-up data.

## Rates

### `GET /api/board`

The live rate board: every live Morpho USDG market with at least 1,000 USDG supplied, largest first, read at one block
every 15 seconds.

```json
{
  "at": 1797162315, "block": "137041547", "window": 21600,
  "rows": [{
    "id": "0xc845...cddd6",
    "collateral": { "token": "0x5d3a...ef34", "symbol": "USDe", "decimals": 18 },
    "lltv": "915000000000000000", "irm": "0x2bd3...0fa1",
    "borrowApr": "41833308294144000", "supplyApr": "37468226080080000",
    "avgBorrowApr": "41790000000000000", "avgSupplyApr": "37400000000000000", "avgSpan": 21700, "avgReady": true,
    "utilization": "895655343115255800", "supplied": "265708958690208", "borrowed": "238879374940160",
    "borrowIndex": "1019942141969088527", "supplyIndex": "1017737372581964074", "fee": "0",
    "realized": { "day": "41900000000000000", "week": "42000000000000000", "month": null }
  }]
}
```

- `borrowApr`, `supplyApr`: the rate at this moment, per year (supply is after Morpho's fee).
- `avgBorrowApr`, `avgSupplyApr`: the time-averaged rate Imperion prices against (growth of the index over the last
  `window` seconds, RateOracle's method). `avgReady` false means it covers less than a quarter of the window.
- `realized`: what borrowers actually paid over the last day, week and month, from the history; null where the history
  does not reach back that far.

### `GET /api/markets`

Every Morpho market that lends USDG and has borrowers (`?all=1`: every USDG market, live or not), largest first.

```json
{ "count": 518, "live": 73, "markets": [{ "id": "0x...", "loanToken": "0x5fc5...d168",
  "collateral": { "token": "0x...", "symbol": "USDe", "name": "...", "decimals": 18 }, "oracle": "0x...",
  "irm": "0x...", "lltv": "915000000000000000", "createdBlock": 45057, "live": true,
  "supplied": "265708958690208", "borrowed": "238879374940160", "utilization": "899...", "fee": "0" }] }
```

### `GET /api/markets/:id`

One market: `{ market, rate, history: { from, accruals } }`. `rate` is its board row (null when not on the board),
`history.from` the time of its first accrual.

### `GET /api/markets/:id/history?bucket=day|hour&from=&to=`

The market's history, one point per bucket (the last state in it), oldest first. `from` and `to` are unix seconds.

```json
{ "id": "0x...", "bucket": "day", "points": [
  { "ts": 1790000000, "borrowIndex": "1000123...", "supplyIndex": "1000101...", "rate": "1585489599",
    "borrowed": "238879374940160", "supplied": "265708958690208" } ] }
```

`rate` is per second (WAD), the rate Morpho charged over the period that ended at that point; multiply by 31,536,000
for a yearly rate. The realized rate between two points is `(i1 - i0) / i0 * 31536000 / (t1 - t0)`.

## Lock your rate

### `GET /api/wallet/:address/loans`

The wallet's Morpho loans on every market on the board (read from the chain, kept 15 seconds per wallet).

```json
{ "wallet": "0x...", "loans": [{ "market": "0xc845...", "borrowShares": "...", "debt": "3412345678901",
  "collateral": "...", "borrowApr": "41833308294144000", "collateralSymbol": "USDe" }] }
```

`debt` is what the wallet owes now (interest accrued to the block, rounded up as Morpho charges).

### `GET /api/quote/lock?market=&term=7|30|90|180&wallet=|notional=`

What locking a loan costs. Give `wallet` to size the lock to that wallet's loan on `market`, or `notional` (raw USDG
units). `term` is in days: 7, 30, 90 or 180 (30 when absent); any other term is a 400.

```json
{ "market": "0x...", "term": 2592000, "wallet": "0x...", "debt": "3412345678901", "notional": "3412345678901",
  "todayApr": "41833...", "avgApr": "41790...", "costAtToday": "11734...", "initialMargin": "34873...",
  "available": true, "pool": "0x...", "lockedRate": "42500...", "fee": "560...", "lockedCost": "12480...",
  "saving": "-746..." }
```

- `costAtToday`: the term's interest if Morpho's rate stayed where it is now. `lockedCost`: the term's interest at the
  locked rate plus the fee. `saving` = `costAtToday - lockedCost` (negative: locking costs more than today's rate if
  nothing changes; that is the price of certainty).
- `available: false` with a `reason` when there is no locked rate to give: before Imperion's contracts are deployed, while
  the market is not taking new risk (the reason names it: `MarketNotOk(2)` halted, `(3)` rate model down, `(4)` average
  not ready), or when the pool is full (`OverCapacity`). The Morpho figures are filled in either way.

## Earn a fixed rate

### `GET /api/quote/earn?market=&term=7|30|90|180&amount=`

One USDG deposit into Morpho with its rate locked in the same transaction.

```json
{ "market": "0x...", "term": 2592000, "amount": "100000000000", "todaySupplyApr": "...", "avgSupplyApr": "...",
  "atTodayRate": "100307...", "available": true, "pool": "0x...", "fee": "16438357", "deposit": "99983561643",
  "fixedRate": "37100...", "atEnd": "100288..." }
```

- `deposit` = `amount` - `fee`: what goes into Morpho. `atEnd`: the deposit plus exactly the fixed interest for the
  term, which is what the position holds at maturity whatever Morpho's rate does (to a few units of rounding). A swap
  settled later keeps both the deposit's interest and the fixed rate for the extra time, so it stays fixed.
- `atTodayRate`: the amount at the end if Morpho's supply rate stayed where it is now, for comparison.
- Early exit closes at the market price: see the position routes. A loss of the Morpho market itself (bad debt
  written off) is not covered: a rate swap fixes the rate, not the credit of the market.
- Before deployment: `available: false` with `model` (the average supply rate, labelled as such).

## Rate caps

### `GET /api/quote/cap?market=&term=7|30|90|180&notional=&strike=`

A cap on Morpho's borrow rate: pay once, and for the term the cap pays back what Morpho charges above `strike` (WAD a
year), up to 25 points above it (`band`).

```json
{ "market": "0x...", "term": 2592000, "notional": "1000000000000", "strike": "60000000000000000",
  "band": "250000000000000000", "todayApr": "...", "avgApr": "...",
  "available": true, "forward": "42500...", "vol": "100000000000000000", "premiumRate": "...",
  "premium": "...", "fee": "...", "cost": "...", "maxPayout": "20547945206",
  "scenarios": [{ "averageRate": "42500...", "payout": "0" }, { "averageRate": "60000...", "payout": "0" },
                { "averageRate": "110000...", "payout": "4109589041" }, { "averageRate": "310000...", "payout": "20547945205" }] }
```

- `cost` = `premium` + `fee`, paid once when buying. `maxPayout` is set aside by the pool, so a cap is always paid.
- `scenarios`: what the cap would pay if Morpho's average for the term came in at the pool's rate, at the strike, 5
  points above it and at the band.
- Before deployment: `available: false`, a `reason`, and `model`: the cap contract's formula applied to the
  time-averaged rate with the starting volatility. It is not a price anyone can buy at, and says so in `model.note`.

## The rate curve

### `GET /api/curve?market=`

The market's expected rate for 7, 30, 90 and 180 days on both sides (each term is its own pool; its mid is the
time-averaged rate moved by what fixed-rate traders are doing), from the latest reading.

```json
{ "market": "0x...", "deployed": true, "average": { "borrow": "...", "supply": "..." },
  "terms": [{ "days": 7, "borrow": { "pool": "0x...", "rate": "42100...", "ready": true, "at": 1797162315 },
              "supply": { "pool": "0x...", "rate": "37300...", "ready": true, "at": 1797162315 } }, ...] }
```

Before deployment `deployed` is false and each side is null; `average` (the time-averaged borrow and supply rate) is
always filled. The same expected rate is published on chain by `ImperionRateFeed` (one per pool, Chainlink's
AggregatorV3 shape, 18 decimals): see CONTRACTS.md.

### `GET /api/curve/history?pool=&from=&to=`

One pool's expected rate over time, at most one point an hour: `{ pool, points: [{ ts, rate, ready }] }`.

### `GET /api/pools`

Every pool with its live figures: `{ deployed, pools: [{ id, market, side (0 borrow, 1 supply), term (seconds),
collateralSymbol, view: { width, stress, feeRate, cash, shares, capReserve, fees, payNotional, recvNotional, ... },
mid, ready, capacity, value, free, imbalance }] }`.

## Lookback

### `GET /api/lookback?market=&days=1..365&notional=`

What locking `notional` (default 1,000,000 USDG) on `market` `days` ago would have saved against paying Morpho's
floating rate since, from the real history.

```json
{ "market": "0x8b16...", "days": 30, "available": true, "partial": false, "coveredDays": 30, "from": 1794570000,
  "notional": "1000000000000",
  "lockRate": "193119134078836720", "lockRateSource": "time-averaged rate", "realizedApr": "234462426805769050",
  "floatingCost": "19321663770", "lockedCost": "15914630873", "saved": "3407032897",
  "path": [{ "ts": 1794600000, "floating": "...", "locked": "..." }] }
```

- `lockRateSource`: Imperion's pool rate for the same term at that moment when the curve history has it (`days` of 7,
  30, 90 or 180; the 30 day pool for any other number), otherwise the time-averaged rate at that moment (before Imperion
  existed there was no pool to lock in).
- `partial`, `coveredDays`, `note`: when the market's history is shorter than `days` (a 180 day lookback on a market
  younger than that), the lookback covers the history there is, from the first moment it has an average, and says so:
  `partial: true`, the days it does cover, and a sentence such as "This market's history starts on 2026-07-23, so this
  covers 143 days, not 180."
- `path`: one point a day, the floating cost so far against the locked cost so far, for a chart.
- `available: false` when the market's history covers less than a day.

## Positions

### `GET /api/wallet/:address/positions`

`{ wallet, positions: [...], orders: [...] }` from the indexed events: every swap (`kind: "swap"`, including locks and
earn positions) and cap (`kind: "cap"`) the wallet holds or held, newest first, and its limit orders. A position row:
`{ kind, id, owner, pool, pay_fixed, earn, notional, rate, fee, margin, opened_block, opened_at, maturity, status
("open" | "ended"), ended_how (0 closed, 1 settled, 2 stopped, 3 liquidated), payout, result, rolled_to, closed_at }`.
For a cap, `rate` is the strike and `margin` the premium paid.

### `GET /api/positions/:id`

One swap. While open, `live` is read from the contracts at request time: `position` (the stored swap), `equity` (what
it is worth closed now), `maintenance`, `marginValue`, `close: { result, remaining, fee, unwindRate }` (what closing
now realizes) and `lock` (the loan it covers, for a lock).

### `GET /api/caps/:id`

One cap, with `live: { cap, payoutNow, growth }` while open.

## Liquidity vaults

### `GET /api/vaults`

`{ deployed, vaults: [vault] }`, every vault the engine is configured with.

### `GET /api/vaults/:address`

```json
{ "vault": "0x...", "name": "Imperion Liquidity, USDe market", "symbol": "iLIQ-USDe", "totalAssets": "1003000000000",
  "totalSupply": "1000000000000000000", "sharePrice": "1003000", "available": "650000000000", "idleBps": 1000,
  "depositsPaused": false, "pastGrowth": { "week": "...", "month": null }, "risk": { "stressLoss": "41000000000" },
  "fees": { "week": "...", "month": "..." },
  "pools": [{ "pool": "0x...", "weightBps": 4000, "share": "...", "assets": "...", "stressLoss": "...",
              "capacity": "...", "imbalance": "...", "fees7d": "...", "fees30d": "..." }] }
```

- `sharePrice`: USDG units for one whole share (10^12 share units: USDG's 6 decimals and 6 of offset).
- `available`: what could be withdrawn right now (idle USDG plus the free part of each pool position).
- `pastGrowth`: the share price's yearly growth over the last week and month, from the engine's record (null until the
  record reaches back that far). It is what happened, not a forecast.
- `risk.stressLoss`: the vault's share of what its pools are sized to lose if the rate moves by each pool's stress move
  for a full term against their open imbalance, plus cap reserves.
- `fees`: swap fees and cap premiums the vault's pools collected, times the vault's share of each pool.

### `GET /api/vaults/:address/history?from=`

`{ vault, points: [{ ts, assets, supply, price }] }`, at most one point an hour.

## The token

### `GET /api/burns?limit=1..500`

The public burn log.

```json
{ "deployed": true, "pot": "0x...", "token": "0x...", "totalSupply": "993400000000000000000000000",
  "potBalance": "12000000000000000",
  "totals": { "burned": "6600000000000000000000000", "ethSpent": "41000000000000000", "burns": "12",
              "lastBurnAt": "1797160000", "since": "1797000000" },
  "next": { "ethToSpend": "12000000000000000", "at": "1797161800", "ready": false, "tokensHeld": "0" },
  "burns": [{ "n": 12, "tx": "0x...", "block": 137000000, "ts": 1797160000, "caller": "0x...",
              "ethSpent": "3000000000000000", "tokensBurned": "500000000000000000000000", "onCurve": false }] }
```

`token` is null until the token is set in the pot after its launch; before the pot is deployed `deployed` is false.
Every burn lowers `totalSupply` by exactly `tokensBurned` (the pot checks it).

### `GET /api/contracts`

`{ chainId, deployed, contracts: { timelock, rates, margin, pools, swaps, caps, orders, lens, splitter, burnPot,
vaults: [...], feeds: [...] }, startBlock }`: every Imperion address the engine knows (null until deployed).

## Engine

### `GET /api/health`

`{ ok, engine: { startedAt, version, lastBoardAt, lastError }, history: { throughBlock, chainHead, behindBlocks,
caughtUp, lastError }, markets: { usdg, live, tracked }, keepers: [{ name, on }], wallets, stream: { clients } }`. `wallets` is the list `/api/keepers` gives.

### `GET /api/keepers`

`{ keepers: [{ name, on, everySeconds, lastRunAt, lastOkAt, lastDetail, lastError }], wallets: [{ roles, address,
ethWei, readAt, low }] }`. `wallets` are the addresses the keepers sign with and their ETH for gas, read every minute;
`low` is true under 0.005 ETH. Keepers: `poke`, `settle`,
`liquidate`, `stop`, `orders` (the desk key) and `burn` (the bot key). Each is on only when its key and contracts are
set.

### `GET /healthz`

`{ "ok": true }` while the process runs.

### `GET /api/stream`

Server-sent events. `event: board` after every board refresh with `{ at, block, rows: [{ id, borrowApr, supplyApr,
avgBorrowApr, utilization }] }`. Every event is also sent on the default stream as `{ event, ...data }`.
