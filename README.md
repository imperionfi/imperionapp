# Imperion

Fixed rates on Morpho's USDG lending markets, on Robinhood Chain (chain id 4663).

[Website](https://imperionfi.xyz) · [X](https://x.com/ImperionFi)

> **Status.** The website and the live rate board are running. The contracts in this repository are **not deployed and not audited**, and $IMPRN is not launched. Until the contracts are live, locking, earning and caps work in practice mode only.

![Imperion](web/public/og.jpg)

## What it does

- **Rate board**: live borrow and supply rates of Morpho's USDG markets, with their history.
- **Lock**: fix the rate of a Morpho loan for 7, 30, 90 or 180 days.
- **Earn**: a fixed rate on a USDG deposit.
- **Caps**: pay the floating rate, up to a ceiling you choose.
- **Orders and vaults**: limit orders on a rate, and the liquidity behind every lock and cap.
- **Practice mode**: try it all with no real money.
- **SDK, API and MCP server**: the same data and quotes for developers and AI agents.

## What is in here

| Folder | What it is |
| --- | --- |
| `web` | The website (Next.js, React, three.js) |
| `protocol/contracts` | Solidity contracts, tests and deploy scripts (Foundry) |
| `protocol/engine` | Reads the chain, keeps the rate history, serves the API, runs the keepers |
| `protocol/packages/sdk` | Typed TypeScript client |
| `protocol/packages/mcp` | MCP server for AI agents |
| `protocol/docs` | Contracts, API, SDK, token, addresses and the self review |

## Run it

Needs Node.js 22 or newer.

```bash
# 1. the engine, on http://127.0.0.1:8788
cd protocol
npm install
npm run build
cp engine/.env.example engine/.env
npm start -w engine

# 2. the website, on http://localhost:3000 (second terminal)
cd web
npm install
cp .env.example .env.local
npm run build
npm start
```

With the default settings the engine replays Morpho's full history first. For a quick start, set
`IMPERION_HISTORY_MODE=sampled` in `engine/.env` and point `IMPERION_RPC_URL` at an archive node.

The token address, X and GitHub links are changed at `/admin`. Set its password with `npm run admin:password` in `web`.

## Test it

```bash
cd protocol && npm test

cd protocol/contracts
bash install-libs.sh
forge test --no-match-path "test/fork/*"
```

## Security

Report a vulnerability as described in [SECURITY.md](protocol/SECURITY.md). The contracts' [self review](protocol/docs/SECURITY_REVIEW.md) is not an external audit. This is experimental software: rates move, positions can be liquidated and tokens can lose all of their value.

## License

MIT. The protocol, engine and SDK are a fork of [Annum](https://github.com/AnnumFi/Annum); see [LICENSE](LICENSE) and [NOTICE](NOTICE).
