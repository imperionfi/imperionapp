# MCP server (`imperion-mcp`)

An MCP server that lets an AI agent read Morpho's real USDG rates on Robinhood Chain, Imperion's curve and quotes, and
prepare unsigned transactions to lock a loan's rate, take a fixed-rate loan in one step, earn a fixed rate or buy a
cap. It never holds a key and never sends anything: every `prepare_*` tool returns transactions for the user's own
wallet to sign.

```json
{ "mcpServers": { "imperion": { "command": "npx", "args": ["-y", "imperion-mcp"], "env": { "IMPERION_ENGINE_URL": "https://<engine host>/api" } } } }
```

`IMPERION_ENGINE_URL` is the engine's API root; `IMPERION_RPC_URL` optionally picks a Robinhood Chain node. Amounts go in as
decimal text: USDG (`"250000"`, `"1000.50"`) and percent a year (`"4.5"`). Answers give raw units and readable text
(`lockedRateText: "4.25%"`, `feeText: "41.09 USDG"`). Quotes and `prepare_*` tools take `term`: 7, 30, 90 or 180 days (30
when absent).

| Tool | What it answers or prepares |
| --- | --- |
| `rate_board` | every live Morpho USDG market: rate now, 6 hour average, utilization, size, realized day / week / month |
| `market_history` | a market's history from its first block, by day or hour |
| `rate_curve` | the expected rate for 7, 30, 90 and 180 days, borrow and supply side |
| `lookback` | what locking N days ago would have saved, from real history (says so when the history is shorter) |
| `wallet_loans` | a wallet's Morpho loans: debt now, collateral, rate now |
| `quote_lock` | locking a loan: today's rate, the average, the locked rate, the fee, the term's cost both ways |
| `quote_earn` | earning a fixed rate: deposit, fixed rate, exact amount at the end |
| `quote_cap` | a cap: premium, fee, most payout, payouts at a few average rates |
| `prepare_lock` | approval (if needed) and the lock, with a rate limit slightly above the quote unless one is given |
| `prepare_fixed_loan` | a fixed-rate loan in one step: the ordered calls to approve, post collateral on Morpho, borrow and lock, with the loan to value |
| `prepare_earn` | approval (if needed) and the deposit with its rate locked |
| `prepare_cap` | approval (if needed) and the cap, cost capped slightly above the quote |
| `positions` | a wallet's locks, swaps, earn positions, caps and limit orders |
| `position` | one swap with its live equity, maintenance and close value |
| `prepare_close` | close a swap or earn position at the market |
| `prepare_settings` | auto-renewal on or off, renewal rate limit, loss limit |
| `vaults` | liquidity vaults: holdings, fees, share price history, what can leave, stress loss |
| `burns` | the token's burn log |
| `engine_status` | whether the engine, its sources and keepers are current |

## A fixed-rate loan in one step

`prepare_fixed_loan` takes `market`, `wallet`, `collateral` (whole tokens of the market's collateral, `"10"`),
`borrow` (USDG), `term`, and optionally `borrowOnly`, `maxRate` and `autoRoll`. It answers with `calls`, each tagged
with its `step` (`approve`, `supplyCollateral`, `borrow`, `approve`, `lock`), to send in order as one EIP-5792 batch
or one after another (then estimate each call's gas only after the one before it has landed, and send it with a
quarter more plus 60,000, as the SDK's `gasFor` does). `loan` gives the loan to value next to the safe LTV (four fifths of the market's liquidation
LTV) and the liquidation LTV; a loan past the safe LTV is refused with `isError`.

When Imperion has no rate for the market yet, `fixed` is false, `lock.reason` says why and `calls` is empty: the tool
never makes up a rate and never swaps a fixed loan for a floating one on its own. Ask again with `borrowOnly: true`
for the Morpho loan alone.

A tool whose data is not there yet (Imperion's contracts not deployed, a market not taking new risk) answers with
`isError` and a plain sentence saying why.
