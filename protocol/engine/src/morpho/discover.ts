// Finds every Morpho market on Robinhood Chain that lends USDG. Morpho announces each market once, in a CreateMarket
// event with its full parameters; the scan reads those events from Morpho's first block to the head (in spans the node
// accepts), keeps the ones whose loan token is the real USDG and reads each collateral token's symbol and decimals.
// Nothing here trusts a symbol: a market lends USDG only when its loan token is USDG's own address.
import { decodeEventLog, toEventSelector, type PublicClient } from "viem";
import { MORPHO, MORPHO_FIRST_BLOCK, MorphoAbi, Erc20Abi, USDG, sameAddress, type MarketState } from "imperion-sdk";
import { getLogsSplit, type GetLogs } from "../chain/client.js";
import { getMeta, setMeta, type DB } from "../db.js";

export const CREATE_MARKET_TOPIC = toEventSelector(MorphoAbi.find((x) => x.type === "event" && x.name === "CreateMarket")!);
/** The node answers at most this many blocks per eth_getLogs. */
export const MAX_SPAN = 10_000_000n;
const ZERO = "0x0000000000000000000000000000000000000000";

export interface MarketRow {
  id: `0x${string}`;
  loanToken: `0x${string}`;
  collateralToken: `0x${string}`;
  oracle: `0x${string}`;
  irm: `0x${string}`;
  lltv: bigint;
  createdBlock: number;
  createdTx: string;
  collateralSymbol: string | null;
  collateralName: string | null;
  collateralDecimals: number | null;
}

export interface DiscoverDeps {
  db: DB;
  client: Pick<PublicClient, "getBlockNumber" | "readContract" | "multicall">;
  getLogs: GetLogs;
  morpho?: `0x${string}`;
  usdg?: `0x${string}`;
  firstBlock?: bigint;
}

type DbMarket = { id: string; loan_token: string; collateral_token: string; oracle: string; irm: string; lltv: string; created_block: number; created_tx: string; collateral_symbol: string | null; collateral_name: string | null; collateral_decimals: number | null };

const fromDb = (r: DbMarket): MarketRow => ({
  id: r.id as `0x${string}`,
  loanToken: r.loan_token as `0x${string}`,
  collateralToken: r.collateral_token as `0x${string}`,
  oracle: r.oracle as `0x${string}`,
  irm: r.irm as `0x${string}`,
  lltv: BigInt(r.lltv),
  createdBlock: r.created_block,
  createdTx: r.created_tx,
  collateralSymbol: r.collateral_symbol,
  collateralName: r.collateral_name,
  collateralDecimals: r.collateral_decimals,
});

export function knownMarkets(db: DB): MarketRow[] {
  return (db.prepare("SELECT * FROM markets ORDER BY created_block, id").all() as DbMarket[]).map(fromDb);
}

export function marketById(db: DB, id: string): MarketRow | null {
  const r = db.prepare("SELECT * FROM markets WHERE id = ?").get(id.toLowerCase()) as DbMarket | undefined;
  return r ? fromDb(r) : null;
}

/** Scans CreateMarket events from the cursor to the head. Returns the USDG markets found in this pass. */
export async function discoverMarkets(d: DiscoverDeps, head?: bigint): Promise<MarketRow[]> {
  const morpho = d.morpho ?? (MORPHO.blue as `0x${string}`);
  const usdg = d.usdg ?? USDG;
  const to = head ?? (await d.client.getBlockNumber());
  const cur = getMeta(d.db, "cursor:create-market");
  let from = cur ? BigInt(cur) + 1n : (d.firstBlock ?? MORPHO_FIRST_BLOCK);
  const found: MarketRow[] = [];
  const ins = d.db.prepare("INSERT OR IGNORE INTO markets (id, loan_token, collateral_token, oracle, irm, lltv, created_block, created_tx) VALUES (?,?,?,?,?,?,?,?)");
  while (from <= to) {
    const end = from + MAX_SPAN - 1n > to ? to : from + MAX_SPAN - 1n;
    const logs = await getLogsSplit((a, b) => d.getLogs({ address: morpho, fromBlock: a, toBlock: b, topics: [CREATE_MARKET_TOPIC] }), from, end);
    d.db.transaction(() => {
      for (const l of logs) {
        const ev = decodeEventLog({ abi: MorphoAbi, data: l.data, topics: l.topics as never }) as unknown as { args: { id: string; marketParams: { loanToken: string; collateralToken: string; oracle: string; irm: string; lltv: bigint } } };
        const p = ev.args.marketParams;
        if (!sameAddress(p.loanToken, usdg)) continue;
        const row = { id: ev.args.id.toLowerCase(), loan: p.loanToken.toLowerCase(), coll: p.collateralToken.toLowerCase(), oracle: p.oracle.toLowerCase(), irm: p.irm.toLowerCase() };
        ins.run(row.id, row.loan, row.coll, row.oracle, row.irm, p.lltv.toString(), Number(l.blockNumber), l.transactionHash!.toLowerCase());
        found.push(marketById(d.db, row.id)!);
      }
      setMeta(d.db, "cursor:create-market", end.toString());
    })();
    from = end + 1n;
  }
  await fillCollateral(d);
  return found.map((m) => marketById(d.db, m.id)!);
}

/** Reads symbol, name and decimals of every collateral token not read yet. A token that does not answer keeps nulls. */
export async function fillCollateral(d: Pick<DiscoverDeps, "db" | "client">): Promise<void> {
  const todo = d.db.prepare("SELECT DISTINCT collateral_token AS t FROM markets WHERE collateral_decimals IS NULL").all() as { t: `0x${string}` }[];
  const upd = d.db.prepare("UPDATE markets SET collateral_symbol = ?, collateral_name = ?, collateral_decimals = ? WHERE collateral_token = ?");
  for (const { t } of todo) {
    if (t === ZERO) {
      upd.run("none", "no collateral", 0, t);
      continue;
    }
    const calls = (["symbol", "name", "decimals"] as const).map((fn) => ({ address: t, abi: Erc20Abi, functionName: fn }));
    const r = (await d.client.multicall({ contracts: calls as never, allowFailure: true })) as { status: string; result?: unknown }[];
    const sym = r[0]?.status === "success" ? String(r[0].result).slice(0, 40) : null;
    const name = r[1]?.status === "success" ? String(r[1].result).slice(0, 80) : null;
    const dec = r[2]?.status === "success" ? Number(r[2].result) : -1; // -1: read, but the token gave no decimals
    upd.run(sym, name, dec, t);
  }
}

export interface MarketSize extends MarketRow {
  state: MarketState;
  /** borrowed assets over supplied assets, in WAD */
  utilization: bigint;
  /** a market is live when somebody borrows from it right now */
  live: boolean;
}

/** Morpho's stored state of every known USDG market, read in batches. */
export async function readStates(d: Pick<DiscoverDeps, "client" | "morpho">, markets: MarketRow[], blockNumber?: bigint): Promise<MarketSize[]> {
  const morpho = d.morpho ?? (MORPHO.blue as `0x${string}`);
  const out: MarketSize[] = [];
  for (let i = 0; i < markets.length; i += 100) {
    const part = markets.slice(i, i + 100);
    const r = await d.client.multicall({ contracts: part.map((m) => ({ address: morpho, abi: MorphoAbi, functionName: "market", args: [m.id] })) as never, allowFailure: false, blockNumber });
    part.forEach((m, k) => {
      const [tsa, tss, tba, tbs, lu, fee] = r[k] as unknown as bigint[];
      const state: MarketState = { totalSupplyAssets: tsa!, totalSupplyShares: tss!, totalBorrowAssets: tba!, totalBorrowShares: tbs!, lastUpdate: lu!, fee: fee! };
      out.push({ ...m, state, utilization: tsa! > 0n ? (tba! * 10n ** 18n) / tsa! : 0n, live: tba! > 0n });
    });
  }
  return out;
}
