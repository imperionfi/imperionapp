# imperion-mcp

An MCP server for Imperion on Robinhood Chain: Morpho's real USDG rates, the rate curve, quotes to lock a loan's rate,
earn a fixed rate or buy a rate cap, positions, vaults and the burn log, and unsigned transactions for the user's
wallet to sign. It holds no key and sends nothing.

```json
{ "mcpServers": { "imperion": { "command": "npx", "args": ["-y", "imperion-mcp"] } } }
```

Tools: `rate_board`, `market_history`, `rate_curve`, `lookback`, `wallet_loans`, `quote_lock`, `quote_earn`,
`quote_cap`, `prepare_lock`, `prepare_fixed_loan`, `prepare_earn`, `prepare_cap`, `positions`, `position`, `prepare_close`,
`prepare_settings`, `vaults`, `burns`, `engine_status`. Amounts go in as decimal text (USDG, percent a year). It reads from the public engine at https://imperion.example/api/engine;
set `IMPERION_ENGINE_URL` to use your own. Full reference: https://imperion.example/docs/mcp.

Robinhood Chain only. MIT. Using Imperion is at your own risk; nothing here is advice or a promise of any return.
