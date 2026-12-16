// The full rate history of every Morpho market that lends USDG, from Morpho's first block to the head.
//
// Morpho emits an event for everything that changes a market's totals (Supply, Withdraw, Borrow, Repay, Liquidate,
// AccrueInterest), and AccrueInterest carries the per-second rate Morpho charged since its previous update. Replaying
// those events in order rebuilds each market's totals exactly, so both share prices (the borrow and supply indices)
// are known after every accrual without reading any historical state (the node prunes it). The replay is checked
// against Morpho's live totals at the head: they must be equal to the unit.
//
// Ranges respect the node: at most 10,000 results and a time budget per eth_getLogs, so spans start at 100,000 blocks,
// halve on a refusal and grow back while results are sparse. Each range is one SQLite transaction with its cursor, so
// a restart resumes exactly where it stopped.
import { decodeEventLog, toEventSelector, type Log, type PublicClient } from "viem";
import { MORPHO, MORPHO_FIRST_BLOCK, MorphoAbi, USDG, borrowIndex, supplyIndex, sameAddress, type MarketState } from "imperion-sdk";
import { getLogsSplit, describeRpcError, type GetLogs } from "../chain/client.js";
import { getMeta, setMeta, type DB } from "../db.js";

const EVENTS = ["CreateMarket", "SetFee", "Supply", "Withdraw", "Borrow", "Repay", "Liquidate", "AccrueInterest"] as const;
export const HISTORY_TOPICS = EVENTS.map((n) => toEventSelector(MorphoAbi.find((x) => x.type === "event" && x.name === n)!));

export interface HistoryDeps {
  db: DB;
  client: Pick<PublicClient, "getBlockNumber" | "getBlock">;
  getLogs: GetLogs;
  morpho?: `0x${string}`;
  usdg?: `0x${string}`;
  firstBlock?: bigint;
  /** blocks kept back from the head (the sequencer's chain rarely reorganises, this keeps a margin) */
  confirmations?: bigint;
  /** largest span asked for in one request */
  maxRange?: bigint;
  /** below this many blocks every event block's time is read exactly */
  exactBelow?: bigint;
}

interface Row extends MarketState {
  rate: bigint;
  lastTs: number;
  lastBlock: number;
  events: number;
}

const zeroFloorSub = (a: bigint, b: bigint) => (a > b ? a - b : 0n);

export class RateHistory {
  readonly d: HistoryDeps;
  head: bigint | null = null;
  lastError: string | null = null;
  private range: bigint;
  constructor(d: HistoryDeps) {
    this.d = d;
    this.range = 100_000n;
  }

  cursor(): bigint {
    const v = getMeta(this.d.db, "cursor:history");
    return v ? BigInt(v) : (this.d.firstBlock ?? MORPHO_FIRST_BLOCK) - 1n;
  }

  /** Blocks of history still to read. */
  behind(): bigint {
    return this.head === null ? 0n : this.head - (this.d.confirmations ?? 20n) - this.cursor();
  }

  /** The time of a block: read from the node and kept. */
  async blockTs(b: bigint): Promise<number> {
    const r = this.d.db.prepare("SELECT ts FROM blocks WHERE number = ?").get(Number(b)) as { ts: number } | undefined;
    if (r) return r.ts;
    const blk = await this.d.client.getBlock({ blockNumber: b });
    const ts = Number(blk.timestamp);
    this.d.db.prepare("INSERT OR IGNORE INTO blocks (number, ts) VALUES (?, ?)").run(Number(b), ts);
    return ts;
  }

  /** Reads ranges until the head (or `maxSteps` ranges). Returns the number of events applied. */
  async step(maxSteps = Infinity): Promise<number> {
    const head = await this.d.client.getBlockNumber();
    this.head = head;
    const to = head - (this.d.confirmations ?? 20n);
    const max = this.d.maxRange ?? 500_000n;
    let applied = 0;
    let steps = 0;
    try {
      let from = this.cursor() + 1n;
      while (from <= to && steps < maxSteps) {
        const end = from + this.range - 1n > to ? to : from + this.range - 1n;
        const morpho = this.d.morpho ?? (MORPHO.blue as `0x${string}`);
        const logs = await getLogsSplit((a, b) => this.d.getLogs({ address: morpho, fromBlock: a, toBlock: b, topics: [HISTORY_TOPICS] }), from, end);
        applied += await this.apply(logs, from, end);
        // spans grow while results are sparse and shrink when they are dense
        if (logs.length < 2_000 && this.range < max) this.range *= 2n;
        else if (logs.length > 6_000 && this.range > 1_000n) this.range /= 2n;
        if (this.range > max) this.range = max;
        from = end + 1n;
        steps++;
      }
      this.lastError = null;
    } catch (e) {
      this.lastError = describeRpcError(e);
      throw e;
    }
    return applied;
  }

  /** Applies one range's logs and moves the cursor to `to`, in one transaction. */
  async apply(logs: Log[], from: bigint, to: bigint): Promise<number> {
    const usdg = this.d.usdg ?? USDG;
    logs.sort((a, b) => (a.blockNumber! === b.blockNumber! ? a.logIndex! - b.logIndex! : a.blockNumber! < b.blockNumber! ? -1 : 1));
    // block times: exact for short ranges (following the head), else the two ends of the range read exactly and the
    // blocks between interpolated
    const exact = to - from < (this.d.exactBelow ?? 64n);
    const times = new Map<bigint, { ts: number; exact: boolean }>();
    if (logs.length) {
      if (exact) {
        for (const b of new Set(logs.map((l) => l.blockNumber!))) times.set(b, { ts: await this.blockTs(b), exact: true });
      } else {
        const a = from - 1n < 0n ? 0n : from - 1n;
        const t0 = await this.blockTs(a);
        const t1 = await this.blockTs(to);
        for (const b of new Set(logs.map((l) => l.blockNumber!))) {
          const known = this.d.db.prepare("SELECT ts FROM blocks WHERE number = ?").get(Number(b)) as { ts: number } | undefined;
          times.set(b, known ? { ts: known.ts, exact: true } : { ts: Math.round(t0 + (Number(b - a) * (t1 - t0)) / Number(to - a || 1n)), exact: false });
        }
      }
    }
    const db = this.d.db;
    const isUsdg = new Set((db.prepare("SELECT id FROM markets").all() as { id: string }[]).map((r) => r.id));
    const state = new Map<string, Row>();
    const load = (id: string): Row | null => {
      if (state.has(id)) return state.get(id)!;
      const r = db.prepare("SELECT * FROM market_state WHERE id = ?").get(id) as { tsa: string; tss: string; tba: string; tbs: string; fee: string; rate: string; last_ts: number; last_block: number; events: number } | undefined;
      if (!r) return null;
      const row: Row = { totalSupplyAssets: BigInt(r.tsa), totalSupplyShares: BigInt(r.tss), totalBorrowAssets: BigInt(r.tba), totalBorrowShares: BigInt(r.tbs), lastUpdate: BigInt(r.last_ts), fee: BigInt(r.fee), rate: BigInt(r.rate), lastTs: r.last_ts, lastBlock: r.last_block, events: r.events };
      state.set(id, row);
      return row;
    };
    const insMarket = db.prepare("INSERT OR IGNORE INTO markets (id, loan_token, collateral_token, oracle, irm, lltv, created_block, created_tx) VALUES (?,?,?,?,?,?,?,?)");
    const insAccrual = db.prepare("INSERT OR IGNORE INTO accruals (market, block, log_index, ts, ts_exact, rate, interest, borrow_index, supply_index, tba, tsa) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
    const upHour = db.prepare("INSERT INTO hourly (market, hour, ts, borrow_index, supply_index, rate, tba, tsa, fee) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(market, hour) DO UPDATE SET ts = excluded.ts, borrow_index = excluded.borrow_index, supply_index = excluded.supply_index, rate = excluded.rate, tba = excluded.tba, tsa = excluded.tsa, fee = excluded.fee");
    const saveState = db.prepare("INSERT INTO market_state (id, tsa, tss, tba, tbs, fee, last_block, last_ts, rate, events) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET tsa = excluded.tsa, tss = excluded.tss, tba = excluded.tba, tbs = excluded.tbs, fee = excluded.fee, last_block = excluded.last_block, last_ts = excluded.last_ts, rate = excluded.rate, events = excluded.events");
    let n = 0;
    db.transaction(() => {
      for (const l of logs) {
        let ev: { eventName: string; args: Record<string, unknown> };
        try {
          ev = decodeEventLog({ abi: MorphoAbi, data: l.data, topics: l.topics as never }) as never;
        } catch {
          continue;
        }
        const id = String(ev.args.id).toLowerCase();
        const at = times.get(l.blockNumber!) ?? { ts: 0, exact: false };
        if (ev.eventName === "CreateMarket") {
          const p = ev.args.marketParams as { loanToken: string; collateralToken: string; oracle: string; irm: string; lltv: bigint };
          if (!sameAddress(p.loanToken, usdg)) continue;
          insMarket.run(id, p.loanToken.toLowerCase(), p.collateralToken.toLowerCase(), p.oracle.toLowerCase(), p.irm.toLowerCase(), p.lltv.toString(), Number(l.blockNumber), l.transactionHash!.toLowerCase());
          isUsdg.add(id);
          if (!load(id)) state.set(id, { totalSupplyAssets: 0n, totalSupplyShares: 0n, totalBorrowAssets: 0n, totalBorrowShares: 0n, lastUpdate: BigInt(at.ts), fee: 0n, rate: 0n, lastTs: at.ts, lastBlock: Number(l.blockNumber), events: 0 });
          continue;
        }
        if (!isUsdg.has(id)) continue;
        const s = load(id);
        if (!s) continue; // created before this engine's first block: never the case from Morpho's first block
        const a = ev.args as Record<string, bigint>;
        switch (ev.eventName) {
          case "SetFee":
            s.fee = a.newFee!;
            break;
          case "Supply":
            s.totalSupplyAssets += a.assets!;
            s.totalSupplyShares += a.shares!;
            break;
          case "Withdraw":
            s.totalSupplyAssets -= a.assets!;
            s.totalSupplyShares -= a.shares!;
            break;
          case "Borrow":
            s.totalBorrowAssets += a.assets!;
            s.totalBorrowShares += a.shares!;
            break;
          case "Repay":
            s.totalBorrowShares -= a.shares!;
            s.totalBorrowAssets = zeroFloorSub(s.totalBorrowAssets, a.assets!);
            break;
          case "Liquidate":
            s.totalBorrowShares -= a.repaidShares!;
            s.totalBorrowAssets = zeroFloorSub(s.totalBorrowAssets, a.repaidAssets!);
            s.totalBorrowAssets -= a.badDebtAssets!;
            s.totalSupplyAssets -= a.badDebtAssets!;
            s.totalBorrowShares -= a.badDebtShares!;
            break;
          case "AccrueInterest": {
            s.totalBorrowAssets += a.interest!;
            s.totalSupplyAssets += a.interest!;
            s.totalSupplyShares += a.feeShares!;
            s.rate = a.prevBorrowRate!;
            const bi = borrowIndex(s).toString();
            const si = supplyIndex(s).toString();
            insAccrual.run(id, Number(l.blockNumber), l.logIndex, at.ts, at.exact ? 1 : 0, s.rate.toString(), a.interest!.toString(), bi, si, s.totalBorrowAssets.toString(), s.totalSupplyAssets.toString());
            upHour.run(id, Math.floor(at.ts / 3600) * 3600, at.ts, bi, si, s.rate.toString(), s.totalBorrowAssets.toString(), s.totalSupplyAssets.toString(), s.fee.toString());
            break;
          }
          default:
            continue;
        }
        s.lastTs = at.ts;
        s.lastUpdate = BigInt(at.ts);
        s.lastBlock = Number(l.blockNumber);
        s.events++;
        n++;
      }
      for (const [id, s] of state) saveState.run(id, s.totalSupplyAssets.toString(), s.totalSupplyShares.toString(), s.totalBorrowAssets.toString(), s.totalBorrowShares.toString(), s.fee.toString(), s.lastBlock, s.lastTs, s.rate.toString(), s.events);
      setMeta(db, "cursor:history", to.toString());
      // the CreateMarket scan in discover.ts shares what this saw
      const c = getMeta(db, "cursor:create-market");
      if (!c || BigInt(c) < to) setMeta(db, "cursor:create-market", to.toString());
    })();
    return n;
  }

  /** The replayed totals of a market, as of the last block applied. */
  replayed(id: string): (MarketState & { lastBlock: number; events: number; rate: bigint }) | null {
    const r = this.d.db.prepare("SELECT * FROM market_state WHERE id = ?").get(id.toLowerCase()) as { tsa: string; tss: string; tba: string; tbs: string; fee: string; rate: string; last_ts: number; last_block: number; events: number } | undefined;
    if (!r) return null;
    return { totalSupplyAssets: BigInt(r.tsa), totalSupplyShares: BigInt(r.tss), totalBorrowAssets: BigInt(r.tba), totalBorrowShares: BigInt(r.tbs), lastUpdate: BigInt(r.last_ts), fee: BigInt(r.fee), rate: BigInt(r.rate), lastBlock: r.last_block, events: r.events };
  }
}

export interface HistoryPoint {
  ts: number;
  borrowIndex: string;
  supplyIndex: string;
  /** per-second rate Morpho charged over the period that ended here, WAD */
  rate: string;
  borrowed: string;
  supplied: string;
}

/** A market's history as one point per bucket (hour or day), the last state in each, oldest first. */
export function historyOf(db: DB, id: string, opts: { from?: number; to?: number; bucket?: "hour" | "day" } = {}): HistoryPoint[] {
  const from = opts.from ?? 0;
  const to = opts.to ?? 2 ** 40;
  const rows = db.prepare("SELECT hour, ts, borrow_index, supply_index, rate, tba, tsa FROM hourly WHERE market = ? AND hour >= ? AND hour <= ? ORDER BY hour").all(id.toLowerCase(), from, to) as { hour: number; ts: number; borrow_index: string; supply_index: string; rate: string; tba: string; tsa: string }[];
  const out: HistoryPoint[] = [];
  const size = opts.bucket === "day" ? 86400 : 3600;
  for (const r of rows) {
    const p = { ts: r.ts, borrowIndex: r.borrow_index, supplyIndex: r.supply_index, rate: r.rate, borrowed: r.tba, supplied: r.tsa };
    const prev = out[out.length - 1];
    if (prev && Math.floor(prev.ts / size) === Math.floor(r.ts / size)) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

/** The last accrual of a market at or before `ts`: the index then. Null before the market's first accrual. */
export function indexAt(db: DB, id: string, ts: number): { ts: number; borrowIndex: bigint; supplyIndex: bigint; rate: bigint } | null {
  const r = db.prepare("SELECT ts, borrow_index, supply_index, rate FROM accruals WHERE market = ? AND ts <= ? ORDER BY ts DESC, block DESC, log_index DESC LIMIT 1").get(id.toLowerCase(), ts) as { ts: number; borrow_index: string; supply_index: string; rate: string } | undefined;
  return r ? { ts: r.ts, borrowIndex: BigInt(r.borrow_index), supplyIndex: BigInt(r.supply_index), rate: BigInt(r.rate) } : null;
}
