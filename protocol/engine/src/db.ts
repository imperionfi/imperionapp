// SQLite through better-sqlite3. Exact amounts are TEXT (decimal strings of raw units) and are only ever summed as
// BigInt in code. Addresses and ids are stored lowercase.
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS blocks (number INTEGER PRIMARY KEY, ts INTEGER NOT NULL);
-- every Morpho market that lends USDG, from Morpho's CreateMarket events
CREATE TABLE IF NOT EXISTS markets (
  id TEXT PRIMARY KEY, loan_token TEXT NOT NULL, collateral_token TEXT NOT NULL, oracle TEXT NOT NULL, irm TEXT NOT NULL,
  lltv TEXT NOT NULL, created_block INTEGER NOT NULL, created_tx TEXT NOT NULL,
  collateral_symbol TEXT, collateral_name TEXT, collateral_decimals INTEGER
);
-- Morpho's totals of every USDG market as replayed from its events, at the block of the last event applied
CREATE TABLE IF NOT EXISTS market_state (
  id TEXT PRIMARY KEY, tsa TEXT NOT NULL, tss TEXT NOT NULL, tba TEXT NOT NULL, tbs TEXT NOT NULL, fee TEXT NOT NULL,
  last_block INTEGER NOT NULL, last_ts INTEGER NOT NULL, rate TEXT NOT NULL, events INTEGER NOT NULL
);
-- one row per AccrueInterest of a USDG market: the rate Morpho charged since its previous update (per second, WAD),
-- the interest, and both indices and totals right after it. ts is exact when the block's time was read, otherwise
-- interpolated between two blocks whose times were read (ts_exact = 0).
CREATE TABLE IF NOT EXISTS accruals (
  market TEXT NOT NULL, block INTEGER NOT NULL, log_index INTEGER NOT NULL, ts INTEGER NOT NULL, ts_exact INTEGER NOT NULL,
  rate TEXT NOT NULL, interest TEXT NOT NULL, borrow_index TEXT NOT NULL, supply_index TEXT NOT NULL,
  tba TEXT NOT NULL, tsa TEXT NOT NULL, PRIMARY KEY (market, block, log_index)
);
CREATE INDEX IF NOT EXISTS accruals_market_ts ON accruals (market, ts);
-- the last state of each market in each hour (unix hour start), for charts and lookbacks
CREATE TABLE IF NOT EXISTS hourly (
  market TEXT NOT NULL, hour INTEGER NOT NULL, ts INTEGER NOT NULL, borrow_index TEXT NOT NULL, supply_index TEXT NOT NULL,
  rate TEXT NOT NULL, tba TEXT NOT NULL, tsa TEXT NOT NULL, fee TEXT NOT NULL, PRIMARY KEY (market, hour)
);
-- every event of Imperion's own contracts, decoded (amounts as decimal strings, addresses lowercase)
CREATE TABLE IF NOT EXISTS imperion_events (
  contract TEXT NOT NULL, name TEXT NOT NULL, tx TEXT NOT NULL, log_index INTEGER NOT NULL, block INTEGER NOT NULL,
  ts INTEGER NOT NULL, args TEXT NOT NULL, PRIMARY KEY (tx, log_index)
);
CREATE INDEX IF NOT EXISTS imperion_events_name ON imperion_events (contract, name, block);
-- swaps (kind 'swap') and caps (kind 'cap') as the events left them
CREATE TABLE IF NOT EXISTS positions (
  kind TEXT NOT NULL, id INTEGER NOT NULL, owner TEXT NOT NULL, pool TEXT NOT NULL, pay_fixed INTEGER, earn INTEGER,
  notional TEXT NOT NULL, rate TEXT NOT NULL, fee TEXT NOT NULL, margin TEXT, opened_block INTEGER NOT NULL, opened_at INTEGER NOT NULL,
  maturity INTEGER, status TEXT NOT NULL, ended_how INTEGER, payout TEXT, result TEXT, rolled_to INTEGER, closed_at INTEGER,
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS positions_owner ON positions (owner, status);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY, owner TEXT NOT NULL, pool TEXT NOT NULL, kind INTEGER NOT NULL, pay_fixed INTEGER NOT NULL,
  notional TEXT NOT NULL, limit_rate TEXT NOT NULL, expiry INTEGER NOT NULL, status TEXT NOT NULL, position_id INTEGER, placed_at INTEGER NOT NULL
);
-- each pool's mid (the expected rate) over time, one row per board refresh
CREATE TABLE IF NOT EXISTS curve_points (pool TEXT NOT NULL, ts INTEGER NOT NULL, mid TEXT NOT NULL, ready INTEGER NOT NULL, PRIMARY KEY (pool, ts));
-- each vault's share price over time (assets per 1e12 share units, i.e. one whole share), one row per board refresh
CREATE TABLE IF NOT EXISTS vault_points (vault TEXT NOT NULL, ts INTEGER NOT NULL, assets TEXT NOT NULL, supply TEXT NOT NULL, price TEXT NOT NULL, PRIMARY KEY (vault, ts));
-- one row a minute for the engine, each data source and each keeper that is on: did its status check pass
CREATE TABLE IF NOT EXISTS checks (at INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, ok INTEGER NOT NULL, PRIMARY KEY (kind, name, at));
CREATE INDEX IF NOT EXISTS checks_at ON checks (at);
CREATE TABLE IF NOT EXISTS keeper_runs (name TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL, detail TEXT, tx TEXT);
CREATE INDEX IF NOT EXISTS keeper_runs_name ON keeper_runs (name, at);
`;

export function openDb(path: string): DB {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.exec(SCHEMA);
  return db;
}

export function getMeta(db: DB, key: string): string | null {
  const r = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return r ? r.value : null;
}

export function setMeta(db: DB, key: string, value: string): void {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

/** Sum of a TEXT column of raw integers, exactly. */
export function sumText(values: (string | null | undefined)[]): bigint {
  let s = 0n;
  for (const v of values) if (v) s += BigInt(v);
  return s;
}
