// Compares the replayed totals of every USDG market with what Morpho stores, at one block. Equal to the unit, or the
// replay is wrong. Run at a recent block: the node prunes old state within minutes.
import type { PublicClient } from "viem";
import { MorphoAbi, MORPHO } from "imperion-sdk";
import type { DB } from "../db.js";

export interface ReplayCheck {
  block: string;
  checked: number;
  equal: number;
  mismatches: { id: string; field: string; replayed: string; morpho: string }[];
}

export async function checkReplay(db: DB, client: Pick<PublicClient, "multicall">, block: bigint, morpho: `0x${string}` = MORPHO.blue as `0x${string}`): Promise<ReplayCheck> {
  const rows = db.prepare("SELECT id, tsa, tss, tba, tbs, fee FROM market_state").all() as { id: `0x${string}`; tsa: string; tss: string; tba: string; tbs: string; fee: string }[];
  const out: ReplayCheck = { block: block.toString(), checked: 0, equal: 0, mismatches: [] };
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    const r = await client.multicall({ contracts: part.map((m) => ({ address: morpho, abi: MorphoAbi, functionName: "market", args: [m.id] })) as never, allowFailure: false, blockNumber: block });
    part.forEach((m, k) => {
      const [tsa, tss, tba, tbs, , fee] = (r[k] as unknown as bigint[]).map(String);
      const fields: [string, string, string][] = [["totalSupplyAssets", m.tsa, tsa!], ["totalSupplyShares", m.tss, tss!], ["totalBorrowAssets", m.tba, tba!], ["totalBorrowShares", m.tbs, tbs!], ["fee", m.fee, fee!]];
      out.checked++;
      const bad = fields.filter(([, a, b]) => a !== b);
      if (bad.length === 0) out.equal++;
      for (const [field, replayed, mo] of bad) out.mismatches.push({ id: m.id, field, replayed, morpho: mo });
    });
  }
  return out;
}
