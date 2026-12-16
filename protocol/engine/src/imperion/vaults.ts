// Liquidity vault data: what each vault holds and where, what it earned in fees, how its share price moved, and the
// risk it carries (the loss its pools are sized to absorb in the stress move, and their open imbalance). Live figures are
// read from the contracts; fees come from the pools' Collected events; the share price history is recorded by the
// engine on every board refresh.
import type { PublicClient } from "viem";
import { ImperionVaultAbi, RatePoolsAbi, WAD, YEAR } from "imperion-sdk";
import type { DB } from "../db.js";
import type { Contracts } from "../config.js";

const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
type Pub = Pick<PublicClient, "multicall">;
const ONE_SHARE = 10n ** 12n; // USDG's 6 decimals plus the vault's 6 decimals of offset

export async function recordVaults(db: DB, pub: Pub, c: Contracts, ts: number) {
  if (!c.vaults.length) return;
  const r = (await pub.multicall({ contracts: c.vaults.flatMap((v) => [{ address: v, abi: ImperionVaultAbi, functionName: "totalAssets" }, { address: v, abi: ImperionVaultAbi, functionName: "totalSupply" }, { address: v, abi: ImperionVaultAbi, functionName: "convertToAssets", args: [ONE_SHARE] }]) as never, allowFailure: true })) as { result?: bigint }[];
  const ins = db.prepare("INSERT OR REPLACE INTO vault_points (vault, ts, assets, supply, price) VALUES (?,?,?,?,?)");
  c.vaults.forEach((v, i) => {
    const [a, s, p] = [r[3 * i]?.result, r[3 * i + 1]?.result, r[3 * i + 2]?.result];
    if (a !== undefined && s !== undefined && p !== undefined) ins.run(v, ts, a.toString(), s.toString(), p.toString());
  });
}

/** The share price's yearly growth over the last `days` (simple), from the recorded history; null when it does not
 *  reach back that far. A past figure, never a promise. */
function growth(db: DB, vault: string, days: number, now: number): string | null {
  const then = db.prepare("SELECT ts, price FROM vault_points WHERE vault = ? AND ts <= ? ORDER BY ts DESC LIMIT 1").get(vault, now - days * 86_400) as { ts: number; price: string } | undefined;
  const last = db.prepare("SELECT ts, price FROM vault_points WHERE vault = ? ORDER BY ts DESC LIMIT 1").get(vault) as { ts: number; price: string } | undefined;
  if (!then || !last || last.ts <= then.ts) return null;
  const p0 = BigInt(then.price);
  const p1 = BigInt(last.price);
  return (((p1 - p0) * WAD * YEAR) / (p0 * BigInt(last.ts - then.ts))).toString();
}

function feesOf(db: DB, pools: string | null, pool: string, since: number): bigint {
  if (!pools) return 0n;
  const rows = db.prepare("SELECT args FROM imperion_events WHERE contract = ? AND name IN ('Collected', 'CapReserved') AND ts >= ?").all(pools, since) as { args: string }[];
  let f = 0n;
  for (const r of rows) {
    const a = JSON.parse(r.args) as { id: string; fee?: string; premium?: string };
    if (a.id.toLowerCase() !== pool) continue;
    f += BigInt(a.fee ?? "0") + BigInt(a.premium ?? "0");
  }
  return f;
}

export async function vaultView(db: DB, pub: Pub, c: Contracts, vault: `0x${string}`, now: number) {
  if (!c.pools) return undefined;
  const fns = ["totalAssets", "totalSupply", "available", "targets", "idleBps", "depositsPaused", "name", "symbol"] as const;
  const r = (await pub.multicall({ contracts: [...fns.map((f) => ({ address: vault, abi: ImperionVaultAbi, functionName: f })), { address: vault, abi: ImperionVaultAbi, functionName: "convertToAssets", args: [ONE_SHARE] }] as never, allowFailure: true })) as { result?: unknown }[];
  const targets = (r[3]?.result as `0x${string}`[] | undefined) ?? [];
  const per = ["sharesOf", "pool", "required", "capacity", "imbalance", "value"] as const;
  const pr = (await pub.multicall({
    contracts: targets.flatMap((id) => [
      { address: c.pools!, abi: RatePoolsAbi, functionName: "sharesOf", args: [id, vault] },
      { address: c.pools!, abi: RatePoolsAbi, functionName: "pool", args: [id] },
      { address: c.pools!, abi: RatePoolsAbi, functionName: "required", args: [id] },
      { address: c.pools!, abi: RatePoolsAbi, functionName: "capacity", args: [id] },
      { address: c.pools!, abi: RatePoolsAbi, functionName: "imbalance", args: [id] },
      { address: c.pools!, abi: RatePoolsAbi, functionName: "value", args: [id] },
      { address: vault, abi: ImperionVaultAbi, functionName: "weightBps", args: [id] },
    ]) as never,
    allowFailure: true,
  })) as { result?: unknown }[];
  const n = per.length + 1;
  let atRisk = 0n;
  const pools = targets.map((id, i) => {
    const g = (k: number) => pr[i * n + k]?.result;
    const shares = (g(0) as bigint) ?? 0n;
    const view = g(1) as { shares: bigint; fees: bigint } | undefined;
    const share = view && view.shares > 0n ? (shares * WAD) / view.shares : 0n; // the vault's share of the pool, WAD
    const required = (g(2) as bigint) ?? 0n;
    const mine = (required * share) / WAD;
    atRisk += mine;
    return {
      pool: id,
      weightBps: Number(g(6) ?? 0),
      share,
      assets: view && view.shares > 0n ? (((g(5) as bigint) ?? 0n) * shares) / view.shares : 0n,
      stressLoss: mine,
      capacity: g(3) ?? null,
      imbalance: g(4) ?? null,
      fees7d: (feesOf(db, c.pools, id, now - 7 * 86_400) * share) / WAD,
      fees30d: (feesOf(db, c.pools, id, now - 30 * 86_400) * share) / WAD,
    };
  });
  return json({
    vault,
    name: r[6]?.result ?? null,
    symbol: r[7]?.result ?? null,
    totalAssets: r[0]?.result ?? null,
    totalSupply: r[1]?.result ?? null,
    sharePrice: r[8]?.result ?? null,
    available: r[2]?.result ?? null,
    idleBps: r[4]?.result ?? null,
    depositsPaused: r[5]?.result ?? null,
    pastGrowth: { week: growth(db, vault, 7, now), month: growth(db, vault, 30, now) },
    risk: { stressLoss: atRisk },
    fees: { week: pools.reduce((a, p) => a + p.fees7d, 0n), month: pools.reduce((a, p) => a + p.fees30d, 0n) },
    pools,
  });
}

export function vaultHistory(db: DB, vault: string, from: number) {
  const rows = db.prepare("SELECT ts, assets, supply, price FROM vault_points WHERE vault = ? AND ts >= ? ORDER BY ts").all(vault.toLowerCase(), from) as { ts: number; assets: string; supply: string; price: string }[];
  const out: typeof rows = [];
  for (const r of rows) {
    if (out.length && Math.floor(out[out.length - 1]!.ts / 3600) === Math.floor(r.ts / 3600)) out[out.length - 1] = r;
    else out.push(r);
  }
  return { vault: vault.toLowerCase(), points: out };
}
