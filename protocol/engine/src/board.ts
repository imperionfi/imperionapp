// The live rate board: every live Morpho USDG market's real rate, read from the chain at one block. For each market:
// the spot rates (what borrowers pay and lenders earn right now), the time-averaged rate Imperion prices against (from
// the indexed history and the index now, computed as RateOracle computes it on chain), utilization, sizes, and the
// realized averages over the last day, week and month.
//
// Three multicalls a refresh, whatever the number of markets: Morpho's totals, the rate model for the elapsed time,
// and the rate model for this moment.
import type { PublicClient } from "viem";
import { MORPHO, MorphoAbi, IrmAbi, accrue, borrowIndex, supplyIndex, supplyRate, utilization, perYear, realizedRate, timeAveragedRate, DEFAULT_WINDOW, type MarketParams, type MarketState } from "imperion-sdk";
import type { DB } from "./db.js";
import { knownMarkets, readStates, type MarketRow } from "./morpho/discover.js";
import { indexAt } from "./morpho/history.js";

export interface BoardRow {
  id: string;
  collateral: { token: string; symbol: string | null; decimals: number | null };
  lltv: string;
  irm: string;
  /** rates per year in WAD, as decimal strings */
  borrowApr: string;
  supplyApr: string;
  /** the time-averaged borrow and supply rates (RateOracle's window) and whether they cover enough time */
  avgBorrowApr: string;
  avgSupplyApr: string;
  avgSpan: number;
  avgReady: boolean;
  utilization: string;
  supplied: string;
  borrowed: string;
  borrowIndex: string;
  supplyIndex: string;
  fee: string;
  /** realized borrow rate over the last day, week and month (null where the history does not reach) */
  realized: { day: string | null; week: string | null; month: string | null };
}

export interface Board {
  at: number;
  block: string;
  window: number;
  rows: BoardRow[];
}

type Client = Pick<PublicClient, "multicall" | "getBlock">;

const asState = (r: unknown): MarketState => {
  const [a, b, c, d, e, f] = r as bigint[];
  return { totalSupplyAssets: a!, totalSupplyShares: b!, totalBorrowAssets: c!, totalBorrowShares: d!, lastUpdate: e!, fee: f! };
};

const paramsOf = (m: MarketRow): MarketParams => ({ loanToken: m.loanToken, collateralToken: m.collateralToken, oracle: m.oracle, irm: m.irm, lltv: m.lltv });

export class RateBoard {
  board: Board | null = null;
  tracked: MarketRow[] = [];
  lastError: string | null = null;
  constructor(
    private db: DB,
    private client: Client,
    private opts: { minSupply: bigint; window?: bigint; morpho?: `0x${string}` } = { minSupply: 1_000_000_000n },
  ) {}

  /** Re-reads every known market's size and keeps the live ones with at least `minSupply` USDG supplied. */
  async retrack(): Promise<MarketRow[]> {
    const states = await readStates({ client: this.client as never, morpho: this.opts.morpho }, knownMarkets(this.db));
    this.tracked = states.filter((s) => s.live && s.state.totalSupplyAssets >= this.opts.minSupply).sort((a, b) => (b.state.totalSupplyAssets > a.state.totalSupplyAssets ? 1 : -1));
    return this.tracked;
  }

  async refresh(now?: number): Promise<Board> {
    const morpho = this.opts.morpho ?? (MORPHO.blue as `0x${string}`);
    const window = this.opts.window ?? DEFAULT_WINDOW;
    const block = await this.client.getBlock({ blockTag: "latest" });
    const at = { blockNumber: block.number! };
    const ms = this.tracked;
    const stored = ((await this.client.multicall({ contracts: ms.map((m) => ({ address: morpho, abi: MorphoAbi, functionName: "market", args: [m.id] })) as never, allowFailure: false, ...at })) as unknown[]).map(asState);
    const ts = block.timestamp;
    const elapsed = (await this.client.multicall({ contracts: ms.map((m, i) => ({ address: m.irm, abi: IrmAbi, functionName: "borrowRateView", args: [paramsOf(m), stored[i]] })) as never, allowFailure: true, ...at })) as { status: string; result?: bigint }[];
    const states = stored.map((s, i) => accrue(s, elapsed[i]?.status === "success" ? elapsed[i]!.result! : 0n, ts));
    const spot = (await this.client.multicall({ contracts: ms.map((m, i) => ({ address: m.irm, abi: IrmAbi, functionName: "borrowRateView", args: [paramsOf(m), states[i]] })) as never, allowFailure: true, ...at })) as { status: string; result?: bigint }[];
    const t = BigInt(now ?? Number(ts));
    const rows: BoardRow[] = ms.map((m, i) => {
      const s = states[i]!;
      const r = spot[i]?.status === "success" ? spot[i]!.result! : 0n;
      const bi = borrowIndex(s);
      const si = supplyIndex(s);
      const obs = this.observations(m.id, t, window);
      const avgB = timeAveragedRate(obs.map((o) => ({ t: o.t, index: o.b })), t, bi, window);
      const avgS = timeAveragedRate(obs.map((o) => ({ t: o.t, index: o.s })), t, si, window);
      const realized = (days: number) => {
        const p = indexAt(this.db, m.id, Number(t) - days * 86400);
        return p ? realizedRate(p.borrowIndex, bi, t - BigInt(p.ts)).toString() : null;
      };
      return {
        id: m.id,
        collateral: { token: m.collateralToken, symbol: m.collateralSymbol, decimals: m.collateralDecimals },
        lltv: m.lltv.toString(),
        irm: m.irm,
        borrowApr: perYear(r).toString(),
        supplyApr: perYear(supplyRate(r, s)).toString(),
        avgBorrowApr: avgB.apr.toString(),
        avgSupplyApr: avgS.apr.toString(),
        avgSpan: Number(avgB.span),
        avgReady: avgB.ready,
        utilization: utilization(s).toString(),
        supplied: s.totalSupplyAssets.toString(),
        borrowed: s.totalBorrowAssets.toString(),
        borrowIndex: bi.toString(),
        supplyIndex: si.toString(),
        fee: s.fee.toString(),
        realized: { day: realized(1), week: realized(7), month: realized(30) },
      };
    });
    this.board = { at: Number(ts), block: block.number!.toString(), window: Number(window), rows };
    return this.board;
  }

  /** Index observations from the history: every accrual in the last two windows plus the newest one before that. */
  observations(id: string, now: bigint, window: bigint): { t: bigint; b: bigint; s: bigint }[] {
    const since = Number(now - 2n * window);
    const before = this.db.prepare("SELECT ts, borrow_index, supply_index FROM accruals WHERE market = ? AND ts < ? ORDER BY ts DESC LIMIT 1").all(id, since) as { ts: number; borrow_index: string; supply_index: string }[];
    const recent = this.db.prepare("SELECT ts, borrow_index, supply_index FROM accruals WHERE market = ? AND ts >= ? ORDER BY ts, block, log_index").all(id, since) as { ts: number; borrow_index: string; supply_index: string }[];
    return [...before, ...recent].map((r) => ({ t: BigInt(r.ts), b: BigInt(r.borrow_index), s: BigInt(r.supply_index) }));
  }

  row(id: string): BoardRow | null {
    return this.board?.rows.find((r) => r.id === id.toLowerCase()) ?? null;
  }
}
