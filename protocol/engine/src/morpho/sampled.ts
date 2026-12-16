// A rate history without eth_getLogs. Some nodes answer contract reads at any past block but refuse long log ranges.
// On those, Morpho's own state is read at evenly spaced past blocks instead of replaying every event.
//
// Nothing is estimated: Morpho's market(id) holds the totals as of its last update and the time of that update, so each
// sample is an exact point on the borrow and supply indices. Only the spacing is coarser than the full replay.
// Markets come from a fixed list, each checked on chain: its loan token must be USDG's own address.
import type { PublicClient } from "viem";
import { MORPHO, MorphoAbi, USDG, borrowIndex, sameAddress, supplyIndex, type MarketState } from "imperion-sdk";
import { getMeta, setMeta, type DB } from "../db.js";
import { fillCollateral } from "./discover.js";

/** The largest USDG markets on 13 December 2026 (docs/ADDRESSES.md). */
export const SEED_MARKETS = [
  "0xc845da65a020ddca5f132efa8fea79676d8edfdea504226a4c01e7a9e34cddd6",
  "0x919a9b6b94dae7c86620eaf7a08e597aae8a4c3a9e9c7671771fbaf62b6b61c7",
  "0x93ed7865910b09f5a2e0dbfd4670c2d3bc1da9647f7c68e7975f37f497898cdb",
  "0x1efd13a2d1dc66a2466e7c25820537028e604791f00454d9c686fdfbf70f404d",
  "0x0309c02dabf0be02682af1a2bde9a457f4df0f0b6bc889cde3f948e5315e4114",
  "0xaa586d26a6fe62d9c0f0948fede6e2130500ac7a655587447e2d4a37e6330589",
  "0x9b4b47cdf7e295341c6c6cdfd3efb9805c4a5b3d580dba0c0c39d3a4232b297b",
  "0x7508bd22c3b5623163666c34ef911c0bc36e36b4fce1a9093b7f22237e9016b0",
  "0x8b16891f032a93b771347c9cb470a780e6699dd701553d3402aa3cdba6189c3e",
  "0xeb1739b2a69dd22a4285d366a06698a01018b37c24d2994fefe19cc72f313613",
] as const;

const DAY = 86_400;
const COARSE_S = 3 * 3_600;
const FINE_S = 30 * 60;
const FINE_SPAN_S = 2 * DAY;
const SPAN_S = 190 * DAY;
const LIVE_EVERY_S = 10 * 60;

export interface SampledDeps {
  db: DB;
  client: Pick<PublicClient, "getBlock" | "readContract" | "multicall">;
  markets?: readonly string[];
  morpho?: `0x${string}`;
  usdg?: `0x${string}`;
}

interface Anchor { block: bigint; ts: number }

export class SampledHistory {
  lastError: string | null = null;
  private liveAt = 0;
  private anchors: Anchor[] = [];
  constructor(private d: SampledDeps) {}

  private get morpho() {
    return this.d.morpho ?? (MORPHO.blue as `0x${string}`);
  }

  /** Reads each listed market's parameters and keeps those that lend the real USDG. */
  async seed(): Promise<void> {
    const ids = (this.d.markets ?? SEED_MARKETS).map((x) => x.toLowerCase() as `0x${string}`);
    const r = (await this.d.client.multicall({ contracts: ids.map((id) => ({ address: this.morpho, abi: MorphoAbi, functionName: "idToMarketParams", args: [id] })) as never, allowFailure: false })) as unknown as [string, string, string, string, bigint][];
    const ins = this.d.db.prepare("INSERT OR IGNORE INTO markets (id, loan_token, collateral_token, oracle, irm, lltv, created_block, created_tx) VALUES (?,?,?,?,?,?,?,?)");
    ids.forEach((id, i) => {
      const [loan, coll, oracle, irm, lltv] = r[i]!;
      if (sameAddress(loan, this.d.usdg ?? USDG)) ins.run(id, loan.toLowerCase(), coll.toLowerCase(), oracle.toLowerCase(), irm.toLowerCase(), lltv.toString(), 0, "");
    });
    await fillCollateral(this.d as never);
  }

  private ids(): `0x${string}`[] {
    return (this.d.db.prepare("SELECT id FROM markets ORDER BY id").all() as { id: `0x${string}` }[]).map((r) => r.id);
  }

  /** A shared endpoint spreads requests over many nodes and some keep no old state: ask again before giving up. */
  private async states(ids: `0x${string}`[], block: bigint): Promise<bigint[][]> {
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.d.client.multicall({ contracts: ids.map((id) => ({ address: this.morpho, abi: MorphoAbi, functionName: "market", args: [id] })) as never, allowFailure: false, blockNumber: block })) as unknown as bigint[][];
      } catch (e) {
        if (attempt >= 8 || !/unknown state|missing trie|state.*(available|pruned)|historical/i.test(String((e as Error)?.message))) throw e;
        await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
      }
    }
  }

  /** Reads every market's stored state at one block and keeps one exact index point per market. */
  async sampleAt(block: bigint): Promise<void> {
    const ids = this.ids();
    if (!ids.length) return;
    const r = await this.states(ids, block);
    const db = this.d.db;
    const has = db.prepare("SELECT 1 FROM accruals WHERE market = ? AND ts = ? LIMIT 1");
    const ins = db.prepare("INSERT OR IGNORE INTO accruals (market, block, log_index, ts, ts_exact, rate, interest, borrow_index, supply_index, tba, tsa) VALUES (?,?,0,?,1,'0','0',?,?,?,?)");
    const hour = db.prepare("INSERT INTO hourly (market, hour, ts, borrow_index, supply_index, rate, tba, tsa, fee) VALUES (?,?,?,?,?,'0',?,?,?) ON CONFLICT(market, hour) DO UPDATE SET ts = excluded.ts, borrow_index = excluded.borrow_index, supply_index = excluded.supply_index, tba = excluded.tba, tsa = excluded.tsa, fee = excluded.fee WHERE excluded.ts > hourly.ts");
    db.transaction(() => {
      ids.forEach((id, i) => {
        const [tsa, tss, tba, tbs, updated, fee] = r[i]!;
        const ts = Number(updated);
        if (!ts || tbs === 0n || has.get(id, ts)) return; // not created yet, never borrowed from, or already kept
        const s: MarketState = { totalSupplyAssets: tsa!, totalSupplyShares: tss!, totalBorrowAssets: tba!, totalBorrowShares: tbs!, lastUpdate: updated!, fee: fee! };
        const b = borrowIndex(s).toString();
        const p = supplyIndex(s).toString();
        ins.run(id, Number(block), ts, b, p, tba!.toString(), tsa!.toString());
        hour.run(id, Math.floor(ts / 3_600) * 3_600, ts, b, p, tba!.toString(), tsa!.toString(), fee!.toString());
      });
    })();
  }

  private async anchor(block: bigint): Promise<Anchor> {
    const b = await this.d.client.getBlock({ blockNumber: block });
    return { block, ts: Number(b.timestamp) };
  }

  /** About which block was mined at `ts`: a line between known blocks. Only the spacing depends on it, never a figure. */
  private blockNear(ts: number): bigint {
    const a = this.anchors;
    let i = 0;
    while (i < a.length - 2 && a[i + 1]!.ts < ts) i++;
    const [p, q] = [a[i]!, a[i + 1]!];
    return p.block + (BigInt(Math.max(0, ts - p.ts)) * (q.block - p.block)) / BigInt(Math.max(1, q.ts - p.ts));
  }

  /** The sample times still missing, newest first, so the recent averages are ready before the long history. */
  plan(now: number, firstTs: number): number[] {
    const done = Number(getMeta(this.d.db, "sampled:to") ?? 0);
    const reached = Number(getMeta(this.d.db, "sampled:from") ?? 0);
    const start = Math.max(firstTs, now - SPAN_S);
    const want: number[] = [];
    for (let t = now - FINE_S; t > now - FINE_SPAN_S; t -= FINE_S) want.push(t);
    for (let t = now - FINE_SPAN_S; t > start; t -= COARSE_S) want.push(t);
    return want.filter((t) => !(reached && t <= done && t >= reached));
  }

  /** Fills the past once. A restart continues from where it stopped. */
  async backfill(onStep?: (left: number) => void): Promise<void> {
    const head = await this.d.client.getBlock({ blockTag: "latest" });
    const now = Number(head.timestamp);
    this.anchors = [];
    for (let k = 0n; k < 24n; k++) this.anchors.push(await this.anchor(1_000n + ((head.number! - 1_000n) * k) / 24n));
    this.anchors.push({ block: head.number!, ts: now });
    const todo = this.plan(now, this.anchors[0]!.ts);
    const oldTo = getMeta(this.d.db, "sampled:to");
    const oldFrom = Number(getMeta(this.d.db, "sampled:from") ?? 0);
    for (let i = 0; i < todo.length; i++) {
      const t = todo[i]!;
      await this.sampleAt(this.blockNear(t));
      // the covered stretch only widens once it joins what an earlier run already had
      if (!oldTo || t <= oldFrom) setMeta(this.d.db, "sampled:from", String(t));
      if (!oldTo && i === 0) setMeta(this.d.db, "sampled:to", String(now));
      onStep?.(todo.length - i - 1);
    }
    setMeta(this.d.db, "sampled:to", String(now));
    if (!getMeta(this.d.db, "sampled:from")) setMeta(this.d.db, "sampled:from", String(now));
  }

  /** Follows the head: one sample every ten minutes. */
  async follow(): Promise<void> {
    const head = await this.d.client.getBlock({ blockTag: "latest" });
    const now = Number(head.timestamp);
    if (now - this.liveAt < LIVE_EVERY_S) return;
    await this.sampleAt(head.number!);
    this.liveAt = now;
    setMeta(this.d.db, "sampled:to", String(now));
  }
}
