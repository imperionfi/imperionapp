// Reads Morpho's whole USDG rate history into the engine database, then checks the replay against Morpho's live
// totals at the block it reached. Read only on the chain.
//   npx tsx scripts/backfill.ts            (IMPERION_DB_PATH picks the database, default engine/data/imperion.sqlite)
import { makeClient, rawGetLogs } from "../src/chain/client.js";
import { openDb } from "../src/db.js";
import { loadConfig } from "../src/config.js";
import { RateHistory } from "../src/morpho/history.js";
import { checkReplay } from "../src/morpho/check.js";
import { fillCollateral } from "../src/morpho/discover.js";

const cfg = loadConfig();
const client = makeClient();
const db = openDb(cfg.dbPath);
const h = new RateHistory({ db, client, getLogs: (a) => rawGetLogs(client, a) });
const t0 = Date.now();
let last = 0;
for (;;) {
  const n = await h.step(20);
  last += n;
  const behind = h.behind();
  console.log(`${new Date().toISOString().slice(11, 19)} block ${h.cursor()} of ${h.head}, ${last} events, ${behind} blocks behind`);
  if (behind <= 0n) break;
}
await fillCollateral({ db, client });
console.log(`history read in ${Math.round((Date.now() - t0) / 1000)} s`);
const report = await checkReplay(db, client, h.cursor());
console.log(`replay check at block ${report.block}: ${report.equal} of ${report.checked} markets equal Morpho's totals`);
for (const m of report.mismatches) console.log("MISMATCH", m);
