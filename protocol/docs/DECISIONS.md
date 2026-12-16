# Decisions

Choices made while building Imperion, and why. Newest at the bottom of each section.

## Reading the real rate

- **Morpho's own deployment, never a guess.** Morpho is not at its usual address on Robinhood Chain; the address came
  from Morpho's documentation and was accepted only after the chain confirmed it (the rate model's `MORPHO()` points
  back at it, and every market id is the hash of the parameters Morpho returns for it).
- **A market lends USDG only when its loan token is USDG's address.** Ten markets lend a token named USDG that is not
  USDG; discovery ignores symbols entirely.
- **Discovery from Morpho's CreateMarket events,** read from block 286 (Morpho's first event) in spans of at most
  10,000,000 blocks, the node's limit for one request, halving a span whenever the node refuses it. The Morpho API was
  used once, only as a cross-check: it lists the same 518 markets.
- **"Live" means somebody borrows from the market right now.** 73 of 518 USDG markets qualify; the rest are listed but
  have no rate worth locking.
- **The floating rate is the change of Morpho's share price.** The borrow index is the price of one borrow share and the
  supply index the price of one supply share, both with Morpho's virtual offsets (`(assets + 1) / (shares + 1e6)`),
  scaled by 1e24 so they start near 1e18. A loan grows exactly as the borrow index, a deposit exactly as the supply
  index, so a swap that pays the change of an index pays exactly what Morpho charged or paid.
- **Accrued in a view, no keeper.** The index "now" adds the interest since Morpho's last update the way Morpho does it
  (its rate model's view, three Taylor terms, the fee as new supply shares). The fork test checks that this equals
  Morpho's own stored index after Morpho accrues, on the real markets.
- **The index is not strictly monotone.** Morpho rounds a repay up to whole units, so a repay of a few shares takes one
  unit off the total debt and the borrow index can fall by one unit over the total borrowed (about 1e-13 on the large
  markets). Every floating leg is floored at zero for this reason.
- **Spot rate** = the rate model's answer for the accrued state (elapsed time zero): the rate at this moment, using the
  rate-at-target Morpho stored at its last update. Rates are quoted per year, simple, 365 days (APR).
- **Imperion prices against a time-averaged rate, not the spot rate.** The average is the growth of the index since the
  newest observation at least 6 hours old, as a simple yearly rate. A borrow that lifts the rate for one block adds
  almost nothing (two seconds at 200% moves a 5% average by under 0.02 points); a rate that stays up moves it in
  proportion to the time it stays. The window is set by the timelock between 1 hour and 7 days.
- **Observations need no keeper.** RateOracle keeps 96 observations a market, written by `poke` at most every
  window / 48. Every Imperion contract pokes on use and the keeper pokes, but if nobody does, the average just covers a
  longer stretch (still the real growth of the index). An average covering less than a quarter of the window is "not
  ready" and nothing is quoted on it, which is the case for the first 90 minutes after a market is listed.
- **The average reads compounded growth as simple interest,** like the floating leg does, so the two agree. Over a long
  stretch with no poke it reads slightly above the per-second rate (by about rate times span over two).
- **The history is a replay of Morpho's events, not a series of reads.** The node prunes historical state within
  minutes, so the past cannot be read; but Morpho emits every change to a market's totals, and AccrueInterest carries
  the exact per-second rate charged since the previous update. Replaying Supply, Withdraw, Borrow, Repay, Liquidate,
  AccrueInterest and SetFee from block 286 rebuilds every USDG market's totals, and so both indices, after every
  accrual. `scripts/backfill.ts` then compares the replay with Morpho's live totals at the block it reached.
- **Block times between read blocks are interpolated.** Logs from this node carry no timestamp, and reading the time
  of every block with an event would take hours. During the backfill each range's two end blocks are read exactly and
  the blocks between are placed linearly (the chain makes about ten blocks a second, so the error is a few minutes at
  most); once the engine follows the head, ranges are short and every block's time is read (`ts_exact = 1`). Index
  values are exact either way; only the time axis is approximate in the backfilled part.
- **Spans adapt to density:** 100,000 blocks to start, doubled while a range returns under 2,000 logs (up to 500,000),
  halved above 6,000, and split in two whenever the node refuses (over 10,000 results or its time budget).

## The swap engine

- **One swap = one ERC-721 token** (`ImperionPositions`, created by the swaps contract in its constructor so the minter can
  never be anyone else). Keeping the token in its own contract also keeps ImperionSwaps under the 24 KB code limit; the
  stock-margin loops and the roll plan live in a linked library (`SwapsExt`) for the same reason.
- **Both legs run until settlement.** The node prunes old state, so the index at the exact maturity second cannot be
  read later. Instead a swap's fixed and floating legs both run until it is settled; settlement opens at maturity, the
  keeper calls it within a minute, and anyone else may. An extra minute adds a minute of both legs at the agreed rate,
  which is fair to both sides.
- **Margin rules** (timelock, inside bounds fixed in code): initial margin = notional x (10% a year over the term +
  0.2%), maintenance = notional x (6% a year over the time left + 0.1%). A 30 day swap on 100,000 USDG needs 1,022 USDG
  to open. Withdrawals must leave the initial margin for the time left.
- **Stock tokens as margin**: NVDA and TSLA on their 24/7 Chainlink feeds, SPY on its 24/5 feed. Haircut 30% while the
  feed is fresh, 50% once it is older than its heartbeat (SPY over a weekend). A feed that does not answer at all counts
  zero, and its token is never sold in a liquidation (it goes back to the owner). Prices are turned into USDG with the
  USDG / USD feed when it reads between 0.5 and 2 dollars, else one to one. At most three stock tokens per swap.
- **Pull payments for third-party actions.** Settle, stop and liquidate credit the owner (`owed`, `owedToken`) instead
  of pushing tokens, so a wallet that cannot receive (USDG can freeze addresses) never blocks a keeper or liquidator.
- **The pool is the other side, and it sets the price.** One pool per Morpho market, side and term. Its liquidity sits
  in a band of `width` (3% to start, bounds 0.5% to 20%) around the time-averaged rate; the band re-centres on that
  rate every block with no keeper, so liquidity is always placed around the current rate. The price inside the band is
  linear in the pool's imbalance E: `rate(E) = average + width * E / K`, with capacity
  `K = pool value * 365 days / (stress * term)`, the imbalance the pool's value covers if the rate moves by `stress`
  (20%) for a whole term. A trade gets the average of the line over its size; none may push |E| past K unless it brings
  it closer to zero; a fixed rate is never quoted below zero.
- **An upfront fee instead of a spread**: `feeRate` a year (0.2% to start, at most 1%) on the notional for the term,
  paid at opening and kept by the pool (a protocol share of up to 20% can be sent to a treasury; 0 to start). An early
  close pays the fee for the time that was left. Fees are visible as fees, which the vault data needs.
- **Pool value in constant time.** Four running totals per side (notional, notional over the opening index, notional
  times rate, and that times the opening time) give the result of every open swap at once. Each total is rounded
  against the pool, so the value never counts more than the swaps will pay; the fuzz test checks the pool's view
  against the sum of every trader's result.
- **Only registered vaults provide liquidity** (the timelock names them). Liquidity leaves only from what is free:
  the value less what the imbalance would lose in the stress move and the most open caps could pay.

## Verified on the real chain

- **13 December 2026, full backfill**: 1,254,150 Morpho events from block 286 to 137,066,747 read in 18 minutes from
  the public node (667,753 accruals, 34,827 market-hours, 250 MB of SQLite). The replayed totals of all 518 USDG
  markets were then compared with Morpho's own `market(id)` at that block: **518 of 518 equal to the unit**
  (supply assets, supply shares, borrow assets, borrow shares and fee).
- The live board on that database showed the USDe market at 4.20% now, 4.20% averaged over 6 hours, 4.19% realized over
  the last day and week and 4.26% over the month, which agrees with Morpho's own figures for the market.
- **Health is measured at the market.** A swap's equity is its margin, its result so far, plus the value of the time it
  has left at the pool's unwind rate, less the fee to close: what it would be worth closed now. With only the result so
  far, a jump in the rate would leave the margin looking fine while the swap already owed far more over its remaining
  term. Because the unwind rate is built on the 6 hour average, a jump shows in equity over hours, which is the time
  keepers have to liquidate while the margin still covers it.
- **Liquidation is a Dutch auction.** Anyone starts it below maintenance (or a day after maturity if a swap was never
  settled). Over `auctionDuration` (1 hour) the discount at which the liquidator buys the stock margin grows from 0 to
  `discountMaxBps` (5%) and the bonus from 0 to `bonusMaxBps` (0.5%) of the notional, paid out of what is left. The
  first liquidator to accept wins, so the discount is the smallest anyone accepts. The swap then closes at the market;
  what is left goes to the owner, a shortfall is the pool's. Adding margin back above maintenance ends the auction.
- **Rolling.** A swap with `autoRoll` opens its next term inside `settle`, for its current holder, at the pool's rate
  then, if that rate is within its `rollLimit` (0: any rate), the market is taking risk, the pool and the Morpho market's
  open-interest cap take it, and the USDG left after settlement (less the new fee) plus its stock margin covers the
  initial margin. Stock margin moves to the new swap. If any of that fails the swap simply ends and everything is
  credited to the holder; a roll never fails a settlement.
- **Open interest is capped to the Morpho market it is on**: the gross notional of every pool on one market and side
  (all terms, both directions) may not pass `oiCapBps` (10% to start, at most 50%) of what Morpho has lent out (borrow
  side) or taken in (supply side) right now. A rate swap market far larger than the loans it is about would let swaps
  move the incentives of the underlying market; at a tenth of it they cannot.

## Lock your rate

- **A lock is a payer swap on the borrow rate, linked to a Morpho loan.** Linking checks on chain that the recipient
  really owes at least the notional on that market, so a "lock" always covers a real loan. Its quote sizes the notional
  to the loan as it is now (`ImperionLens.lockQuote` with notional 0). Net, the borrower pays Morpho's floating rate on the
  loan and receives it back from the swap, so the cost of the term is the locked rate plus the fee.
- **Renewal sizes itself to the loan.** A linked lock that rolls is re-sized to the debt at that moment (interest
  added, repayments taken off); a repaid loan lets the lock end.
- **Quotes come from the contracts** (eth_call to the lens), so a quote is exactly what a transaction in that block
  would get. Before deployment the API still answers with the real Morpho figures (debt, today's rate, the average,
  what the term costs at today's rate, the initial margin) and says why the locked rate is not there.

## Rate caps

- **A cap is a call spread on the term's average rate**, settled on Morpho's borrow index: it pays the interest above
  the strike, at most 25 points a year above it (`BAND`). The ceiling makes every cap fully backed: the pool sets the
  maximum payout aside from free liquidity when the cap is sold, so a cap is paid in full whatever happens. A borrower
  with a cap on their loan pays at most the strike for the term while Morpho's average stays within 25 points of it.
- **Priced from the rate pool.** The forward is the pool's own fixed rate for the term (its mid), so a cap and a lock on
  the same pool agree; the model is Bachelier (normal) on the average, whose spread is vol x sqrt(term / 3 years). The
  volatility is per pool, set by the timelock between 1% and 300% (10% to start). The normal distribution uses Zelen and
  Severo's approximation (error under 7.5e-8); the SDK computes the identical integers, checked by shared test vectors.
- **The premium is earned evenly over the term** in the pool's value (unearned premium is held back), so liquidity
  that leaves early does not walk off with premium for risk the pool still carries.

## Earn a fixed rate

- **An earn position is a receiver swap on the supply rate whose margin is a Morpho deposit in the same market.** The
  deposit earns exactly the supply index's growth, the swap pays exactly that growth away and receives the fixed rate,
  so the end amount is the deposit plus the fixed interest to a few units of rounding (a fuzz test varies Morpho's rate
  over the term and checks it; a fork test does it on the real USDe market with a real deposit and withdrawal). The fee
  is taken from the amount before it is deposited. Such a position cannot fall below maintenance through rates alone.
- **What it does not cover:** a loss of the Morpho market itself. If bad debt is written off, the deposit is worth less
  and the swap's floating leg is floored at zero, so the loss is the lender's, as it would be in Morpho directly.
- **Settlement needs Morpho's liquidity.** Ending an earn position withdraws its deposit; if the market is fully
  borrowed at that moment the settlement waits (the keeper retries) and both legs keep running, so it stays fixed.
- **Rolling re-deposits everything** less the next term's fee.

## The rate curve

- **Terms are pools.** 7, 30, 90 and 180 days on each side of each listed market are separate pools with their own
  liquidity, so each term has its own price; together they are the curve. A swap's term is fixed from the moment it
  opens (it matures `term` seconds later), rather than all swaps sharing calendar dates: a borrower can lock at any
  moment for exactly the term they want.
- **180 days is the longest term, and 365 is not one** (13 December 2026). A loan kept for months can be fixed for half
  a year in one go, so 180 day pools sit beside 7, 30 and 90 on both sides of every market, with the same rules: margin,
  the fee and a cap's ceiling are all yearly rates over the term, so at 180 days a swap posts about 5.1% of its notional
  to open and a cap sets aside 12.3% of its notional, and a pool covers a sixth of the imbalance it would at 30 days on
  the same liquidity. A full year is not offered, for two reasons. A fixed rate for a whole year on markets that have
  lent for less than a year is too much risk for the pools to carry: they would be pricing a rate over a span no market
  here has lived through, and sized for the stress move over a full year a pool would cover half the imbalance of a 180
  day pool on the same liquidity, so its price would move twice as far on every trade. And the longest term sets how
  long a clean wind-down takes: if a market ever has to be wound down, new risk stops at once but open swaps run to
  maturity, so the longest term is how long the pools, the vaults' liquidity behind them and the keepers have to be kept
  going. `RatePools.MAX_TERM` is 180 days in code, so no pool, and so no swap or cap, can be opened for longer. The
  rehearsal trades all four terms straight after the deploy and runs the 90 and 180 day swaps to settlement on a local
  fork (24 of 24 checks).
- **The expected rate on chain** is each pool's mid, readable by any contract through `ImperionRateFeed`
  (AggregatorV3 shape). It is computed in the block it is read and reverts while there is no price, so it never hands a
  consumer a stale or empty number.
- **Limit orders hold their USDG in `ImperionOrders`** (margin, the most fee accepted and a tip) and anyone may run one
  once the pool's rate reaches the limit; Imperion's keeper checks open orders every 15 seconds. The contract has no owner
  and no settings. An order opens exactly the swap the owner would have opened (including a lock linked to the owner's
  loan, or an earn position), and returns what the fee did not use.
- **The lookback uses the real history**: the borrow index then and now gives exactly what floating cost; the rate a
  lock would have had is Imperion's own pool rate then when the engine has it, otherwise the time-averaged rate then (the
  response says which).

## Liquidity

- **Vaults are ERC-4626 on USDG** with a 6-decimal offset (virtual shares), so a donation before the first deposit
  cannot steal it. A vault spreads its USDG over up to nine pools by target weights the timelock sets (at least 2% stays
  idle, 10% to start) and earns what its pools earn: swap fees, cap premiums and the pools' side of every swap result,
  which can be negative. The guardian can pause deposits; withdrawals are never paused by the vault itself.
- **Every term has liquidity from the first deposit: one vault per market, its targets set at deployment** (13 December
  2026). The deploy script gives each listed market its own vault and sets that vault's targets on the market's eight
  pools (7, 30, 90 and 180 days, borrow and supply side) before it hands the vault to the timelock, so the first deposit
  and a `rebalance` put liquidity behind every term and no timelock step is needed at launch. One vault per market, not
  one for all of them, because a vault holds at most nine pools (eight per market fits, forty for five markets does not,
  and that bound stays as reviewed), and because a loss on one Morpho market then stays with the liquidity behind that
  market. The starting weights are the same on both sides: 6% to the 7 day pool, 13% to 30 days, 12% to 90 days and 14%
  to 180 days (45% a side, 10% idle). A pool's capacity is its value times 365 over the stress move times the term, so
  the same USDG covers a sixth as much at 180 days as at 30; the longer terms get more than an even share to keep their
  prices from moving a long way on modest trades, but not in proportion to the term, which would leave the short terms
  with almost nothing. On a vault of 1,000,000 USDG the most open imbalance each pool takes (where its price reaches the
  edge of its band) is about 15.6 million USDG at 7 days, 7.9 million at 30, 2.4 million at 90 and 1.4 million at 180,
  on each side. The timelock can change any vault's targets with `setTargets` after 48 hours, as before; the rehearsal
  trades every term on the USDe market straight after the deploy.
- **Liquidity is placed around the current rate by the pool, not by the vault.** Each pool's band is centred on
  Morpho's time-averaged rate and moves with it every block, so a vault's liquidity never sits at a stale rate and
  nobody has to move it. `rebalance` only restores the split between pools and the idle buffer; the keeper calls it when
  the idle buffer is more than 2% of the vault's value off target.
- **Withdrawals come from idle USDG, then from each pool's free liquidity.** What backs open swaps and caps stays until
  they end; `maxWithdraw` says how much can leave right now, and the vault data API shows it.

## Safety

- **The circuit breaker lives in RateOracle.status** and stops new risk (new swaps, caps, rolls, limit orders, liquidity
  leaving a pool) when: the guardian halted the market; Morpho's rate model does not answer; the market's collateral
  oracle does not answer (Morpho can then take no borrows or liquidations there: the market is in effect paused); the
  rate at this moment is more than `maxJump` (15 points to start, bounds 5 to 100) from the time-averaged rate; or the
  supply index fell (a loss written off) within the last day. Closing, settling, adding margin and liquidating never
  depend on it, so nobody is ever locked in a position by it.
- **Every swap has a loss limit**: the margin posted unless the owner sets another (never zero). Once the loss at the
  market reaches it, anyone may close the swap for a small tip (1 USDG to start, at most 5) and the owner keeps the rest.
- **48 hours for every rule change.** ImperionTimelock owns every contract with an owner and cannot be set below 48 hours.
  Every rule's bounds are constants in the contracts, so even a queued call cannot set a fee, a margin or a band outside
  them (a test queues a 50% fee and watches it fail after the wait). There are no upgradeable proxies: what is deployed
  is what runs. The guardian (a separate wallet) can only make things safer at once: halt a market, stop a pool taking
  trades, pause a margin token or a vault's deposits; it can lift its own halts.
- **ImperionOrders, ImperionRateFeed and ImperionLens have no owner at all.**
- **Stock-collateral Morpho markets pause themselves when their price is stale**, because their Morpho oracles refuse
  stale stock prices (a fork test ten days ahead shows it). The breaker reads that as "in effect paused" and takes no new
  risk there until the price is fresh again; existing swaps keep running and can always be closed.
- **The security review, invariants and Slither results** are in SECURITY_REVIEW.md. The deploy script deploys,
  configures and hands every contract to the timelock in one run, leaves the deployer with no role, and writes the
  address file the engine reads; a fork test runs it end to end and then uses the result.

## Builders

- **The SDK is the one place the arithmetic lives off chain**, written in exact integers step for step like the
  contracts (shared vectors check Morpho's accrual and cap prices to the unit). It wraps every engine route and builds
  unsigned transactions; it never signs. `imperion-sdk` and `imperion-mcp` were free on npm on 13 December 2026; both build
  and pack cleanly and are not published.
- **The MCP server takes decimal text** ("250000" USDG, "4.5" percent) and answers with raw units plus readable text,
  so an agent never has to scale numbers itself. Every `prepare_*` tool protects the user with a rate limit just past
  the quote (1% of the rate plus 0.1 point) unless one is given, and refuses with a plain sentence when there is no
  price to protect.
- **Smoke test on real data (13 December 2026)**: the engine started against the public node with the backfilled
  database, caught up, and through the MCP server over stdio answered the board (USDe at 4.18% now, 4.19% averaged),
  a real wallet's 3.4M USDG loan on the USDe market, a lock quote with the real figures and `available: false` before
  deployment, and a 30 day lookback on the NVDA market (3,480 USDG saved per million by locking then).
- **The rehearsal** (`engine/scripts/rehearsal.ts`) runs all of Imperion on a local anvil copy of Robinhood Chain: the real
  deploy script and the admin's acceptance, liquidity through the vault, a swap, an earn position, a cap and two limit
  orders, then the engine (indexer, API, keepers) against the copy, a month passed, and the keepers settling. It refuses
  any node but the local one. 13 December 2026: 20 of 20 checks passed (lock quote 4.19% on the USDe market, the order
  keeper ran the reachable order and left the other, the settle keeper ended all four positions, the earn position paid
  100,301.84 USDG against 100,291.57 quoted for 30 days, settled a day late at the same fixed rate).
- **What the rehearsal caught and fixed**: the indexer decoded every contract's events with one merged ABI, where an
  ERC-20 and an ERC-721 `Transfer` collide (now each contract's own ABI); and keepers signed through the default node
  list rather than the node the engine was given (now `cfg.rpcUrls`, the same node everything reads). In the run that
  found the second, two keeper transactions from a fresh throwaway key were refused by the public node for having no
  balance; nothing was broadcast.
