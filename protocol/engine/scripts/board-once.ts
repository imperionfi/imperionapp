// Prints the live rate board once from the local database and the chain. Read only.
//   npx tsx scripts/board-once.ts
import { formatUnits } from "viem";
import { makeClient } from "../src/chain/client.js";
import { openDb } from "../src/db.js";
import { loadConfig } from "../src/config.js";
import { RateBoard } from "../src/board.js";
import { fillCollateral } from "../src/morpho/discover.js";

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
const client = makeClient();
await fillCollateral({ db, client });
const board = new RateBoard(db, client, { minSupply: cfg.historyMinSupply });
await board.retrack();
const b = await board.refresh();
const pct = (s: string | null) => (s === null ? "   -  " : `${Number(formatUnits(BigInt(s), 16)).toFixed(2).padStart(6)}%`);
console.log(`block ${b.block}, ${b.rows.length} markets`);
for (const r of b.rows.slice(0, 15)) {
  console.log(`${(r.collateral.symbol ?? "?").padEnd(12)} supplied ${formatUnits(BigInt(r.supplied), 6).split(".")[0]!.padStart(10)} borrow now ${pct(r.borrowApr)} avg ${pct(r.avgBorrowApr)} day ${pct(r.realized.day)} week ${pct(r.realized.week)} month ${pct(r.realized.month)} lend now ${pct(r.supplyApr)}`);
}
