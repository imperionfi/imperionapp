# Contracts

Solidity 0.8.26, Foundry, in `contracts/src`. Not deployed yet; the deploy script writes every address to
`contracts/broadcast/mainnet.env`, which the engine reads (`IMPERION_ADDRESSES_FILE`) and serves at `/api/contracts`.
Units: USDG amounts in raw units (6 decimals); rates per year in WAD (1e18 = 100%); indices start near 1e18; times in
unix seconds. `market` is a Morpho market id; `pool` is `keccak256(abi.encode(market, side, term))` with side 0 (borrow
rate) or 1 (supply rate) and term 7, 30, 90 or 180 days in seconds.

## RateOracle

Morpho's real rate for each listed market.

- `index(market, side)`, `indices(market)`: the borrow and supply share prices now, interest accrued to this block.
- `spot(market)` returns `(borrowApr, supplyApr, utilization, borrowed, supplied)`: the rate at this moment.
- `twar(market, side)` returns `(apr, span, ready)`: the 6 hour time-averaged rate Imperion prices against.
- `status(market)`: 0 OK, 1 not listed, 2 halted, 3 rate model down, 4 average not ready, 5 Morpho's price oracle down
  (the market is in effect paused), 6 rate jump, 7 loss within the last day. Anything but 0 stops new risk.
- `debtOf(market, wallet)`, `depositOf(market, supplyShares)`, `marketNow(market)`, `params(market)`,
  `markets(i)`, `marketCount()`, `isListed(market)`, `observation(market, k)`, `observationCount(market)`.
- `poke(market)`: write an observation when one is due (anyone).
- Timelock: `list`, `delist`, `setWindow` (1 hour to 7 days), `setMaxJump` (5 to 100 points). Guardian: `setHalted`.
- Events: `Listed`, `Delisted`, `Halted`, `Observed`, `LossSeen`, `WindowSet`, `MaxJumpSet`.

## RatePools

The other side of every swap and cap, and the price.

- `quote(pool, payFixed, notional)` returns `(rate, fee)`; reverts `MarketNotOk(status)`, `Inactive`, `NoLiquidity`,
  `OverCapacity(capacity)`.
- `mid(pool)` returns `(rate, ready)`: the expected rate (what `ImperionRateFeed` publishes).
- `unwindQuote(pool, payFixed, notional, remaining)`: the rate and fee to close early.
- `pool(pool)`: `{ market, side, term, active, width, stress, feeRate, cash, shares, capReserve, fees, payNotional,
  recvNotional }`; `value`, `capacity`, `required`, `free`, `imbalance`, `openResult`, `unearned`, `marketCap(market,
  side)`, `grossNotional(market, side)`, `sharesOf(pool, vault)`, `assetsOf(pool, shares)`, `sharesFor(pool, assets)`,
  `feeFor(pool, notional, duration)`, `poolId(market, side, term)`, `poolIds(i)`, `poolCount()`, `info(pool)`.
- Vaults only: `deposit(pool, assets)`, `withdraw(pool, shares, to)`.
- Bounds in code: term 1 to 180 days (`MIN_TERM`, `MAX_TERM`), width 0.5% to 20%, stress 5% to 100%, fee rate up
  to 1% a year, open-interest cap up to 50% of the Morpho market, protocol share of fees up to 20%. Timelock:
  `createPool`, `setPool`, `setVault`, `setOiCap`, `setProtocolShare`, `setDesks` (once). Guardian: `setActive`.
- Events: `PoolCreated`, `PoolSet`, `PoolActive`, `Deposited`, `Withdrawn`, `Booked`, `Collected`, `Paid` (with any
  shortfall), `CapReserved`, `CapReleased`.

## ImperionSwaps

Swaps, locks and earn positions. Each is an ERC-721 token in `positions()` (an `ImperionPositions`, "Imperion Swap").

- `open(OpenParams)`: `{ pool, payFixed, notional, margin, limitRate, lossLimit, autoRoll, rollLimit, linkLoan,
  recipient, deadline }`. Pulls margin and the fee. `limitRate`: the most a payer pays, the least a receiver gets.
  `lossLimit` 0 means the margin. `linkLoan` (payers on the borrow rate) links the lock to the recipient's Morpho loan,
  which must be at least the notional.
- `openEarn(EarnParams)`: `{ pool (supply side), amount, minRate, autoRoll, rollLimit, recipient, deadline }`. Deposits
  `amount - fee` into Morpho and receives the fixed rate on it.
- `addMargin(id, token, amount)` (anyone; USDG or a listed stock token, at most three per swap),
  `withdrawMargin(id, token, amount, to)` (holder; keeps initial margin for the time left),
  `setSettings(id, autoRoll, rollLimit, lossLimit)` (holder).
- `close(id, limitRate, to)` (holder): close at the market; pays out at once. `settle(id)` (anyone, from maturity):
  returns the new swap's id when it rolled, else 0 and the payout is credited. `stop(id)` (anyone, once the loss at the
  market reaches the loss limit; a small tip to the caller). `startAuction(id)`, `cancelAuction(id)`,
  `liquidate(id, maxPay)` (anyone). `claim(to)`, `claimToken(token, to)`.
- Views: `position(id)`, `ownerOf(id)`, `tokensOf(id)`, `collateral(id, token)`, `result(id)` (both legs so far),
  `closeValue(id)` returns `(result, remaining, fee, unwindRate)`, `marginValue(id)`, `equity(id)` (worth closed now),
  `maintenance(id)`, `initialMargin(notional, duration)`, `healthy(id)`, `auctionProgress(id)`, `owed(account)`,
  `owedToken(account, token)`, `nextId()`.
- Rules (timelock, `setRules`): initial band 10% a year + 0.2%, maintenance 6% + 0.1%, auction 1 hour, discount up to
  5%, bonus up to 0.5% of notional, stop tip 1 USDG, minimum notional 100 USDG; each inside bounds in code.
- Events: `Opened`, `MarginChanged`, `SettingsChanged`, `Ended(id, how, result, remaining, fee, payout, shortfall)`
  (how: 0 close, 1 settle, 2 stop, 3 liquidate), `Rolled(oldId, newId)`, `AuctionStarted`, `AuctionCancelled`,
  `Liquidated`, `Claimed`.

## ImperionCaps

- `quote(pool, notional, strike)`: `{ forward, vol, premiumRate, premium, fee, maxPayout, term }`.
- `buy(pool, notional, strike, maxCost, to, deadline)`; `settle(id)` (anyone, from the end); `claim(to)`.
- `cap(id)`, `payoutNow(id)`, `volOf(pool)`, `owed(account)`, `positions()` (ERC-721, "Imperion Cap"), `BAND` (25%).
- Timelock: `setVol(pool, vol)` (1% to 300%). Events: `Bought`, `Settled`, `Claimed`, `VolSet`.

## ImperionOrders

No owner. `place(Order)` holds the order's USDG; `ready(id)` returns `(ok, rate)`; `execute(id)` (anyone, tip to the
caller); `cancel(id)` (owner); `order(id)`. An order: `{ owner, kind (0 swap, 1 earn), payFixed, linkLoan, autoRoll,
expiry, pool, notional (amount for earn), margin, maxFee, limitRate, rollLimit, lossLimit, tip }`. Events: `Placed`,
`Executed`, `Cancelled`.

## ImperionVault

ERC-4626 on USDG, one per listed market ("Imperion Liquidity, USDe market", iLIQ-USDe, 12 decimals), at most nine pools
each; the deploy sets each vault's targets on its market's eight pools (7, 30, 90 and 180 days, both sides). `deposit`, `mint`, `withdraw`, `redeem`, `totalAssets`,
`available()` (what can leave now), `maxWithdraw`, `maxRedeem`, `targets()`, `weightBps(pool)`, `idleBps`,
`rebalance()` (anyone). Timelock: `setTargets(pools, weights, idle)`. Guardian: `setDepositsPaused`. Events:
`TargetsSet`, `Rebalanced`, `DepositsPaused`, plus ERC-4626's.

## ImperionRateFeed

One per pool, no owner: `latestRoundData()`, `latestAnswer()`, `decimals()` (18), `description()`, `pool()`. Reverts
`NotReady` while the pool has no price; `getRoundData` reverts `NoHistory`.

## ImperionLens

Read-only: `loan(market, wallet)`, `loans(wallet)`, `lockQuote(pool, wallet, notional)` (notional 0 sizes it to the
wallet's loan), `earnQuote(pool, amount)`, `lockOf(id)`.

## MarginAssets

`price(token, amount)` returns `(usdgValue, fresh, ok)`; `marginValue(token, amount)` (after the haircut); `asset(token)`;
`accepts(token)`; `tokens(i)`, `tokenCount()`. Timelock: `list(token, feed, heartbeat, haircutBps, staleHaircutBps)`
(haircut 5% to 80%), `delist`. Guardian: `setPaused`.

## ImperionTimelock

`queue(target, value, data, eta)`, `execute(...)`, `cancel(id)`, `queued(id)`, `delay()` (48 hours to 30 days),
`admin()`, `acceptOwnershipOf(targets)`. Events: `Queued`, `Executed`, `Cancelled`, `DelaySet`, `AdminSet`.

## Token: ImperionSplitter and ImperionBurnPot

See TOKEN.md. Splitter: `sweep()`, `claim()`, `distribute()`, `claimToken()`, `retry()`, `undivided()`, totals.
Pot: `setToken(token)` (setter, once), `burn(minTokensOut)` (anyone), `preview()` returns `(amount, nextAt, ready,
tokens)`, `market()`, totals; event `Burned(n, caller, ethSpent, tokensBurned, onCurve)`.
