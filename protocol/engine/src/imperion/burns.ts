// The public burn log: every buy-and-burn the pot made (ETH spent, tokens burned, total supply down by exactly that),
// the totals, and what the next burn would do and when. Read from the pot's Burned events and its views.
import type { PublicClient } from "viem";
import { ImperionBurnPotAbi, Erc20Abi } from "imperion-sdk";
import type { DB } from "../db.js";
import type { Contracts } from "../config.js";

const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export async function burnsView(db: DB, pub: Pick<PublicClient, "multicall" | "getBalance">, c: Contracts, limit = 100) {
  if (!c.burnPot) return { deployed: false, token: null, burns: [] };
  const pot = c.burnPot;
  const fns = ["token", "preview", "totalBurned", "totalEthSpent", "burnCount", "lastBurnAt", "startedAt"] as const;
  const r = (await pub.multicall({ contracts: fns.map((f) => ({ address: pot, abi: ImperionBurnPotAbi, functionName: f })) as never, allowFailure: true })) as { result?: unknown }[];
  const token = ((r[0]?.result as string | undefined) ?? "").toLowerCase();
  const set = /^0x[0-9a-f]{40}$/.test(token) && !/^0x0{40}$/.test(token);
  let supply: bigint | null = null;
  if (set) {
    const s = (await pub.multicall({ contracts: [{ address: token as `0x${string}`, abi: Erc20Abi, functionName: "totalSupply" }] as never, allowFailure: true })) as { result?: bigint }[];
    supply = s[0]?.result ?? null;
  }
  const preview = r[1]?.result as readonly [bigint, bigint, boolean, bigint] | undefined;
  const rows = db.prepare("SELECT tx, block, ts, args FROM imperion_events WHERE contract = ? AND name = 'Burned' ORDER BY block DESC, log_index DESC LIMIT ?").all(pot, limit) as { tx: string; block: number; ts: number; args: string }[];
  return json({
    deployed: true,
    pot,
    token: set ? token : null,
    totalSupply: supply,
    potBalance: await pub.getBalance({ address: pot }),
    totals: { burned: r[2]?.result ?? null, ethSpent: r[3]?.result ?? null, burns: r[4]?.result ?? null, lastBurnAt: r[5]?.result ?? null, since: r[6]?.result ?? null },
    next: preview ? { ethToSpend: preview[0], at: preview[1], ready: preview[2], tokensHeld: preview[3] } : null,
    burns: rows.map((x) => {
      const a = JSON.parse(x.args) as { n: string; caller: string; ethSpent: string; tokensBurned: string; onCurve: boolean };
      return { n: Number(a.n), tx: x.tx, block: x.block, ts: x.ts, caller: a.caller, ethSpent: a.ethSpent, tokensBurned: a.tokensBurned, onCurve: a.onCurve };
    }),
  });
}
