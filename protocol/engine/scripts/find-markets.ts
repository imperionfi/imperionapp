// Finds every Morpho market on Robinhood Chain that lends USDG and prints them by size. Read only.
//   npx tsx scripts/find-markets.ts [--json out.json]
import { writeFileSync } from "node:fs";
import { formatUnits } from "viem";
import { makeClient, rawGetLogs } from "../src/chain/client.js";
import { openDb } from "../src/db.js";
import { discoverMarkets, knownMarkets, readStates } from "../src/morpho/discover.js";

const client = makeClient();
const db = openDb(process.env.IMPERION_DB_PATH || ":memory:");
await discoverMarkets({ db, client, getLogs: (a) => rawGetLogs(client, a) });
const all = await readStates({ client }, knownMarkets(db));
all.sort((a, b) => (b.state.totalSupplyAssets > a.state.totalSupplyAssets ? 1 : -1));
const live = all.filter((m) => m.live);
let supply = 0n;
let borrow = 0n;
for (const m of all) {
  supply += m.state.totalSupplyAssets;
  borrow += m.state.totalBorrowAssets;
}
console.log(`USDG markets ${all.length}, live (borrowed from) ${live.length}, supplied ${formatUnits(supply, 6)} USDG, borrowed ${formatUnits(borrow, 6)} USDG`);
for (const m of live.slice(0, 30)) {
  console.log(`${m.id} ${(m.collateralSymbol ?? "?").padEnd(14)} lltv ${formatUnits(m.lltv, 16).padStart(5)}% supply ${formatUnits(m.state.totalSupplyAssets, 6).padStart(18)} borrow ${formatUnits(m.state.totalBorrowAssets, 6).padStart(18)} util ${formatUnits(m.utilization, 16).slice(0, 6)}% created ${m.createdBlock}`);
}
const i = process.argv.indexOf("--json");
if (i > 0) writeFileSync(process.argv[i + 1]!, JSON.stringify(live, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
