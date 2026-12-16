# Security review

A self review of Imperion's contracts, written before any deployment. It is not an external audit. It says what each
contract trusts, what must always hold and how that is tested, what a static analyser found and what was done about
it, and the risks that remain by design.

## Scope

| Contract | Role | Owner |
| --- | --- | --- |
| `RateOracle` | Morpho's indices, spot and time-averaged rates, observations, the circuit breaker | timelock |
| `RatePools` | the other side of every swap and cap; prices, liquidity, open-interest cap | timelock |
| `ImperionSwaps` (+ `SwapsExt` library) | swaps, locks, earn positions; margin, settlement, roll, liquidation, stops | timelock |
| `ImperionPositions` | the ERC-721 token of each swap or cap; only its creating desk mints and burns | none |
| `MarginAssets` | stock tokens accepted as margin and their Chainlink valuation | timelock |
| `ImperionCaps` | rate caps; premiums, reserves, settlement | timelock |
| `ImperionOrders` | limit orders | none |
| `ImperionVault` | ERC-4626 liquidity vault over the pools | timelock |
| `ImperionRateFeed` | a pool's expected rate as an AggregatorV3 feed | none |
| `ImperionLens` | read-only views | none |
| `ImperionTimelock` | owns everything above that has an owner; 48 hours minimum | its admin |
| `ImperionSplitter`, `ImperionBurnPot` | the token's buyback and burn (see TOKEN.md) | none |

No contract is upgradeable. There is no proxy and no `delegatecall` to anything but the `SwapsExt` library, whose
address is fixed when ImperionSwaps is deployed.

## Trust

- **Morpho** (`0x9D53...1010`) and its adaptive curve rate model are trusted to report their own state. Imperion reads
  `market(id)`, `idToMarketParams(id)`, `position(id, user)` and the rate model's `borrowRateView`, and calls `supply`
  and `withdraw` for earn positions with no callback data. A market is listed only if its parameters hash to its id,
  its loan token is USDG and its rate model is enabled by Morpho.
- **Chainlink feeds** for NVDA, TSLA, SPY and USDG / USD. A feed that reverts, answers zero or less, answers from the
  future or reports an unfinished round counts as no answer.
- **USDG** is a standard ERC-20 with 6 decimals. Its issuer can freeze addresses; Imperion never pushes payouts to a holder
  from a third party's transaction (settle, stop, liquidate credit `owed`, which the holder claims), so a frozen holder
  blocks nobody else.
- **The timelock's admin** can change rules after 48 hours, inside bounds written into each contract. **The guardian**
  can only halt (a market, a pool, a margin token, a vault's deposits) and lift its own halts.

## What must always hold (and the tests that check it)

Invariant tests (`contracts/test/invariant`) drive the desk with random valid actions in random order (swaps both ways,
earn positions, stock margin in, margin out, closes, settlements, stops, auctions and liquidations, caps bought and
settled, liquidity in and out, Morpho's rate moving, stock prices moving, time passing) and check after every step:

1. The swaps contract holds at least every open swap's USDG margin plus everything it has credited.
2. Every open earn position's deposit is in Morpho, held by the swaps contract, share for share.
3. The pools contract holds at least the cash of every pool.
4. The pools' running totals are exactly the open swaps (per side and direction), and so is the open interest.
5. A pool never counts more than its swaps will pay it (its estimate plus every trader's result is at most zero).
6. Every open cap's largest payout is reserved, and the caps contract holds what it credited.
7. Every open swap has a holder and a non-zero loss limit.

Fuzz tests check, among others: the two sides of a swap never pay out more than they take (rounding always favours the
pool); the pool's view of open results mirrors the traders' to a few units; an earn position ends with exactly the
deposit plus the fixed interest whatever Morpho's rate does over the term; the time-averaged rate of a steady rate is
that rate wherever observations fall; the borrow index holds through borrows and repays; a cap's price lies between
zero and its band and falls as the strike rises.

Shared vectors check that the SDK and the contracts compute Morpho's accrual and the cap price to the same integer.

Fork tests run on a copy of Robinhood Chain against the real Morpho, USDG, stock tokens and feeds: the oracle's index
equals Morpho's own after Morpho accrues; a swap settles on the real index; a real rate jump (a borrow that takes the
USDe market to full utilization) leads to a liquidation while the margin still covers it; a real borrower locks and
renews; an earn position deposits into and withdraws from the real market and ends with the exact fixed amount; the
deploy script deploys, configures and hands everything to the timelock, and a vault, a lock and an earn position work
on the result.

## Design choices that close attack paths

- **Prices use a 6 hour time-averaged rate.** Moving Morpho's rate for a block (a flash borrow, a large deposit) moves
  the price by almost nothing; moving it for hours costs that many hours of real interest.
- **The circuit breaker** stops new risk when the rate at this moment sits more than 15 points from the average, so the
  lag of the average cannot be traded against.
- **Health is measured at the market** (the remaining term at the unwind rate), so a rate that moved shows in margin at
  once and liquidation happens while margin still covers it.
- **Caps are fully reserved**: the most a cap can pay is set aside out of free liquidity when it is sold.
- **Open interest is capped** to 10% of each Morpho market's size, so Imperion cannot become large enough to move the
  incentives of the market it settles on.
- **Liquidity cannot run from losses**: it leaves only from what open swaps and caps do not need, and not while the
  breaker is on.
- **Only registered vaults provide liquidity to pools**, and vaults use virtual shares, so the first-depositor
  inflation attack has nothing to work on. Pools account their cash internally; a donation changes nothing.
- **Rounding favours the pool everywhere**: a trader's gain is rounded down, a loss up; the pool's view of what it is owed
  is rounded down.
- **Every external entry point that moves value is `nonReentrant`**; position state is written before tokens are minted
  (ERC-721 receivers can run code) and checks run before tokens are pulled.
- **Third parties never push tokens** to a holder; payouts they trigger are credited and claimed.

## Static analysis (Slither 0.11.6)

Run over `contracts/src` (dependencies excluded). Findings by detector and what was done:

| Detector | Count | Verdict |
| --- | --- | --- |
| arbitrary-send-erc20 (high) | 1 | False positive: `SwapsExt.sellTokens` pulls USDG from `buyer`, which is always `msg.sender` of `liquidate` (the library cannot see that). |
| divide-before-multiply | 7 | Intended: `CapMath`'s fixed-point normal distribution and exp; the SDK repeats the exact steps and the vectors match. |
| incorrect-equality | 7 | Intended zero checks (no auction, no capacity, no time, nothing to withdraw). |
| reentrancy-no-eth | 3 | Each in a `nonReentrant` function, calling only Imperion's own contracts, Morpho or the token being moved. `addMargin` was reordered to check the token before pulling it. |
| uninitialized-local | 9 | Intended zero defaults. |
| unused-return | 30 | Tuple fields not needed at that call site, or `poke`'s boolean; none is a value whose failure goes unnoticed. |
| calls-loop, timestamp, reentrancy-benign/events, missing-zero-check, informational | rest | Reviewed; the time checks are the product (terms, auctions, averages); loops are bounded (at most three stock tokens a swap, nine pools a vault, 96 observations). |

## Risks that remain by design

- **A rate move beyond the margin band.** Margins cover a 10% move a year over the term at opening and 6% for
  maintenance. A jump much larger than that (Morpho's rate model goes to four times its target rate at full
  utilization) can push a swap past its margin before anyone liquidates it; the pool then takes the shortfall. Pools
  are sized so their value covers a 20% move for a full term on their whole imbalance; a larger, longer move can make a
  pool pay winners less than they are owed (`Paid` reports any shortfall). Liquidity providers carry this risk and are
  paid fees for it.
- **The rate a roll gets.** Anyone may settle a matured swap, and a rolling swap opens its next term at the pool's rate
  in that block. A holder who cares sets a `rollLimit`; with none, any rate is accepted.
- **Morpho's own risk.** Imperion fixes a rate, not credit: a loss written off in a Morpho market falls on lenders,
  including earn positions, as it would in Morpho directly. The breaker stops new risk for a day after one.
- **Stock margin over a weekend.** SPY's feed stands still from Friday's close; while it is older than its heartbeat
  SPY counts with a 50% haircut instead of 30%, which can bring a swap under maintenance over a weekend.
- **Morpho's liquidity.** An earn position's deposit can only leave when the market has unborrowed USDG; until then its
  settlement waits (both legs keep running, so it stays fixed).
- **Keepers.** Nothing depends on Imperion's keeper for correctness (settlement, liquidation, stops and orders are open to
  anyone), but if nobody runs them, swaps settle late and liquidations happen later.

## Verification

`contracts/deploy/verify-inputs.sh` writes the standard JSON input of every contract (Blockscout accepts it) and, with
the deploy's address file, prints the verification command for each deployed contract. Compiler 0.8.26, via IR,
optimizer runs 1, EVM version cancun, no metadata hash.
