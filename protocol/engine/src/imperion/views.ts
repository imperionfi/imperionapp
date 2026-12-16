// Positions, caps, orders, the rate curve and the lookback, for the API. Lists come from the indexed events; the live
// figures of an open position (equity, maintenance, what closing now pays) are read from the contracts at request time.
import type { PublicClient } from "viem";
import { ImperionSwapsAbi, ImperionCapsAbi, ImperionLensAbi, RatePoolsAbi, realizedRate, timeAveragedRate, interestFor, DEFAULT_WINDOW } from "imperion-sdk";
import type { DB } from "../db.js";
import { TERM_DAYS } from "../api/params.js";
import type { Contracts } from "../config.js";
import { indexAt } from "../morpho/history.js";

const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
type Pub = Pick<PublicClient, "multicall" | "readContract">;

export interface PoolRow {
  id: `0x${string}`;
  market: `0x${string}`;
  side: number;
  term: number;
}

/** Every pool the pools contract created, from its events. */
export function poolsOf(db: DB, pools: string | null): PoolRow[] {
  if (!pools) return [];
  return (db.prepare("SELECT args FROM imperion_events WHERE contract = ? AND name = 'PoolCreated' ORDER BY block, log_index").all(pools) as { args: string }[]).map((r) => {
    const a = JSON.parse(r.args) as { id: string; market: string; side: number; term: number };
    return { id: a.id.toLowerCase() as `0x${string}`, market: a.market.toLowerCase() as `0x${string}`, side: Number(a.side), term: Number(a.term) };
  });
}

/** Reads each pool's mid and stores it: the history of the expected rate. */
export async function recordCurve(db: DB, pub: Pub, c: Contracts, ts: number) {
  const ps = poolsOf(db, c.pools);
  if (!ps.length || !c.pools) return [];
  const r = (await pub.multicall({ contracts: ps.map((p) => ({ address: c.pools!, abi: RatePoolsAbi, functionName: "mid", args: [p.id] })) as never, allowFailure: true })) as { status: string; result?: readonly [bigint, boolean] }[];
  const ins = db.prepare("INSERT OR REPLACE INTO curve_points (pool, ts, mid, ready) VALUES (?,?,?,?)");
  const out = ps.map((p, i) => ({ ...p, mid: r[i]?.result?.[0] ?? null, ready: r[i]?.result?.[1] ?? false }));
  db.transaction(() => {
    for (const p of out) if (p.mid !== null) ins.run(p.id, ts, p.mid.toString(), p.ready ? 1 : 0);
  })();
  return out;
}

/** The rate curve of a market now: each term's expected rate on both sides, from the latest reading. */
export function curveOf(db: DB, c: Contracts, market: string, avg: { borrow: string; supply: string } | null) {
  const ps = poolsOf(db, c.pools).filter((p) => p.market === market.toLowerCase());
  const latest = (pool: string) => db.prepare("SELECT ts, mid, ready FROM curve_points WHERE pool = ? ORDER BY ts DESC LIMIT 1").get(pool) as { ts: number; mid: string; ready: number } | undefined;
  const terms = TERM_DAYS.map((d) => {
    const at = (side: number) => {
      const p = ps.find((x) => x.side === side && x.term === d * 86_400);
      const l = p ? latest(p.id) : undefined;
      return p ? { pool: p.id, rate: l?.mid ?? null, ready: !!l?.ready, at: l?.ts ?? null } : null;
    };
    return { days: d, borrow: at(0), supply: at(1) };
  });
  return { market: market.toLowerCase(), deployed: ps.length > 0, average: avg, terms };
}

export function curveHistory(db: DB, pool: string, from: number, to: number) {
  const rows = db.prepare("SELECT ts, mid, ready FROM curve_points WHERE pool = ? AND ts >= ? AND ts <= ? ORDER BY ts").all(pool.toLowerCase(), from, to) as { ts: number; mid: string; ready: number }[];
  // at most one point an hour
  const out: { ts: number; rate: string; ready: boolean }[] = [];
  for (const r of rows) {
    const p = { ts: r.ts, rate: r.mid, ready: !!r.ready };
    if (out.length && Math.floor(out[out.length - 1]!.ts / 3600) === Math.floor(r.ts / 3600)) out[out.length - 1] = p;
    else out.push(p);
  }
  return { pool: pool.toLowerCase(), points: out };
}

/** What locking `notional` on `market` `days` ago would have saved against paying Morpho's floating rate since, from
 *  the real history. The rate a lock would have had then is Imperion's pool rate for that term (`poolDays`) from that
 *  moment when the curve history has it, otherwise the time-averaged rate of that moment (and says which). When the
 *  market's history is shorter than `days`, it covers the history there is, from the first moment it has an average,
 *  and says so plainly (`partial`, `coveredDays`, `note`). */
export function lookback(db: DB, market: string, days: number, notional: bigint, now: number, indexNow: bigint, pool: string | null, poolDays = 30) {
  let t0 = now - days * 86_400;
  let then = indexAt(db, market, t0);
  let partial = false;
  if (!then) {
    const first = db.prepare("SELECT MIN(ts) AS ts FROM accruals WHERE market = ?").get(market) as { ts: number | null } | undefined;
    const start = first?.ts == null ? null : first.ts + Number(DEFAULT_WINDOW);
    if (start === null || now - start < 86_400) return { market, days, available: false, reason: "the history of this market covers less than a day" };
    t0 = start;
    then = indexAt(db, market, t0)!;
    partial = true;
  }
  const obs = (db.prepare("SELECT ts, borrow_index FROM accruals WHERE market = ? AND ts < ? AND ts >= ? ORDER BY ts").all(market, then.ts, then.ts - 2 * Number(DEFAULT_WINDOW)) as { ts: number; borrow_index: string }[]).map((r) => ({ t: BigInt(r.ts), index: BigInt(r.borrow_index) }));
  const avgThen = timeAveragedRate(obs, BigInt(then.ts), then.borrowIndex);
  const curve = pool ? (db.prepare("SELECT mid FROM curve_points WHERE pool = ? AND ts <= ? AND ts >= ? ORDER BY ts DESC LIMIT 1").get(pool, t0, t0 - 3600) as { mid: string } | undefined) : undefined;
  const coveredDays = partial ? Math.floor((now - then.ts) / 86_400) : days;
  const since = new Date(then.ts * 1000).toISOString().slice(0, 10);
  const lockRate = curve ? BigInt(curve.mid) : avgThen.apr;
  const span = BigInt(now - then.ts);
  const floating = indexNow > then.borrowIndex ? (notional * (indexNow - then.borrowIndex)) / then.borrowIndex : 0n;
  const locked = interestFor(notional, lockRate, span);
  // the path, one point a day: what the floating rate had cost by then and what the lock would have
  const hours = db.prepare("SELECT ts, borrow_index FROM hourly WHERE market = ? AND ts > ? ORDER BY hour").all(market, then.ts) as { ts: number; borrow_index: string }[];
  const daily: typeof hours = [];
  for (const h of hours) {
    if (daily.length && Math.floor(daily[daily.length - 1]!.ts / 86_400) === Math.floor(h.ts / 86_400)) daily[daily.length - 1] = h;
    else daily.push(h);
  }
  const grow = (i: bigint) => (i > then.borrowIndex ? (notional * (i - then.borrowIndex)) / then.borrowIndex : 0n);
  const path = daily.map((d) => ({ ts: d.ts, floating: grow(BigInt(d.borrow_index)).toString(), locked: interestFor(notional, lockRate, BigInt(d.ts - then.ts)).toString() }));
  return json({
    market,
    days,
    available: true,
    partial,
    coveredDays,
    ...(partial ? { note: `This market's history starts on ${since}, so this covers ${coveredDays} days, not ${days}.` } : {}),
    from: then.ts,
    notional,
    lockRate,
    lockRateSource: curve ? `imperion ${poolDays} day pool` : "time-averaged rate",
    realizedApr: realizedRate(then.borrowIndex, indexNow, span),
    floatingCost: floating,
    lockedCost: locked,
    saved: floating - locked,
    path,
  });
}

/** One swap: what the events say, and live figures while it is open. */
export async function swapView(db: DB, pub: Pub, c: Contracts, id: number) {
  const row = db.prepare("SELECT * FROM positions WHERE kind = 'swap' AND id = ?").get(id) as Record<string, unknown> | undefined;
  if (!row || !c.swaps) return undefined;
  if (row.status !== "open") return json({ ...row, live: null });
  const calls = [
    { address: c.swaps, abi: ImperionSwapsAbi, functionName: "position", args: [BigInt(id)] },
    { address: c.swaps, abi: ImperionSwapsAbi, functionName: "equity", args: [BigInt(id)] },
    { address: c.swaps, abi: ImperionSwapsAbi, functionName: "maintenance", args: [BigInt(id)] },
    { address: c.swaps, abi: ImperionSwapsAbi, functionName: "closeValue", args: [BigInt(id)] },
    { address: c.swaps, abi: ImperionSwapsAbi, functionName: "marginValue", args: [BigInt(id)] },
    ...(c.lens ? [{ address: c.lens, abi: ImperionLensAbi, functionName: "lockOf", args: [BigInt(id)] }] : []),
  ];
  const r = (await pub.multicall({ contracts: calls as never, allowFailure: true })) as { status: string; result?: unknown }[];
  const cv = r[3]?.result as readonly [bigint, bigint, bigint, bigint] | undefined;
  return json({
    ...row,
    live: {
      position: r[0]?.result ?? null,
      equity: r[1]?.result ?? null,
      maintenance: r[2]?.result ?? null,
      marginValue: r[4]?.result ?? null,
      close: cv ? { result: cv[0], remaining: cv[1], fee: cv[2], unwindRate: cv[3] } : null,
      lock: r[5]?.result ?? null,
    },
  });
}

export async function capView(db: DB, pub: Pub, c: Contracts, id: number) {
  const row = db.prepare("SELECT * FROM positions WHERE kind = 'cap' AND id = ?").get(id) as Record<string, unknown> | undefined;
  if (!row || !c.caps) return undefined;
  if (row.status !== "open") return json({ ...row, live: null });
  const r = (await pub.multicall({ contracts: [{ address: c.caps, abi: ImperionCapsAbi, functionName: "cap", args: [BigInt(id)] }, { address: c.caps, abi: ImperionCapsAbi, functionName: "payoutNow", args: [BigInt(id)] }] as never, allowFailure: true })) as { result?: unknown }[];
  const p = r[1]?.result as readonly [bigint, bigint] | undefined;
  return json({ ...row, live: { cap: r[0]?.result ?? null, payoutNow: p?.[0] ?? null, growth: p?.[1] ?? null } });
}

export function walletPositions(db: DB, wallet: string) {
  const rows = db.prepare("SELECT * FROM positions WHERE owner = ? ORDER BY opened_block DESC LIMIT 200").all(wallet.toLowerCase());
  const orders = db.prepare("SELECT * FROM orders WHERE owner = ? ORDER BY id DESC LIMIT 100").all(wallet.toLowerCase());
  return json({ wallet: wallet.toLowerCase(), positions: rows, orders });
}
