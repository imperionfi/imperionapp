# imperion-sdk

Typed client for Imperion on Robinhood Chain: Morpho's real USDG rates, the rate curve, quotes to lock a rate, earn a
fixed rate or buy a rate cap, positions, and unsigned transactions for every action. Exact integer arithmetic that
matches the contracts. One dependency: viem.

```ts
import { Imperion, formatRate } from "imperion-sdk";

// reads from the public engine at https://imperion.example/api/engine; pass { engineUrl } to use your own
const imperion = new Imperion();
const { rows } = await imperion.board();
console.log(rows.map((r) => `${r.collateral.symbol} ${formatRate(BigInt(r.borrowApr))}`));

// read a market's rate straight from the chain, no engine
const rate = await imperion.readRate(rows[0].id as `0x${string}`);
```

Full reference: https://imperion.example/docs/sdk. Robinhood Chain only (chain id 4663). MIT. Using Imperion is at your own
risk; nothing here is advice or a promise of any return.
