// The keepers of the swap desk. Each one reads first (multicall) and sends a transaction only when the contract will
// accept it; every transaction is simulated before it is sent (wallet.ts), so a call that would revert costs nothing.
//   poke      writes an observation of each listed market's rate when one is due (the average needs none, but it
//             stays at its six-hour window this way)
//   settle    settles swaps and caps from maturity (rolling ones roll inside the settlement)
//   liquidate starts the auction of a swap below maintenance, and liquidates it once the auction has run far enough
//   stop      closes a swap at the market once its loss reaches its loss limit
//   orders    runs limit orders whose rate is reached
// Every decision about amounts lives in the contracts; the keepers only call them.
import { maxUint256, type PublicClient } from "viem";
import { ImperionSwapsAbi, ImperionCapsAbi, ImperionOrdersAbi, RateOracleAbi, ImperionVaultAbi, Erc20Abi } from "imperion-sdk";
import type { Keeper } from "../engine.js";
import type { DB } from "../db.js";
import type { Contracts } from "../config.js";
import type { Signer } from "./wallet.js";

type Pub = Pick<PublicClient, "multicall" | "readContract" | "getBlock">;
const now = async (pub: Pub) => Number((await pub.getBlock({ blockTag: "latest" })).timestamp);
const short = (e: unknown) => String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? e).slice(0, 100);

function openSwaps(db: DB): number[] {
  return (db.prepare("SELECT id FROM positions WHERE kind = 'swap' AND status = 'open' ORDER BY id").all() as { id: number }[]).map((r) => r.id);
}

export function pokeKeeper(pub: Pub, signer: Signer | null, c: Contracts, everyMs = 5 * 60_000): Keeper {
  return {
    name: "poke",
    everyMs,
    on: !!signer && !!c.rates,
    async run() {
      const n = Number(await pub.readContract({ address: c.rates!, abi: RateOracleAbi, functionName: "marketCount" }));
      const ids = (await pub.multicall({ contracts: Array.from({ length: n }, (_, i) => ({ address: c.rates!, abi: RateOracleAbi, functionName: "markets", args: [BigInt(i)] })) as never, allowFailure: false })) as `0x${string}`[];
      const done: string[] = [];
      for (const id of ids) {
        try {
          const r = await signer!.send(c.rates!, RateOracleAbi as never, "poke", [id], { onlyIf: (x) => x === true });
          if (r) done.push(r.hash);
        } catch (e) {
          done.push(`skip ${id.slice(0, 10)}: ${short(e)}`);
        }
      }
      return { detail: done.length ? `poked ${done.length}` : "nothing due" };
    },
  };
}

export function settleKeeper(pub: Pub, signer: Signer | null, db: DB, c: Contracts, everyMs = 60_000): Keeper {
  return {
    name: "settle",
    everyMs,
    on: !!signer && !!c.swaps,
    async run() {
      const t = await now(pub);
      const ids = openSwaps(db);
      const out: string[] = [];
      if (ids.length) {
        const ps = (await pub.multicall({ contracts: ids.map((id) => ({ address: c.swaps!, abi: ImperionSwapsAbi, functionName: "position", args: [BigInt(id)] })) as never, allowFailure: true })) as { status: string; result?: { maturity: number; openedAt: number; auctionAt: number } }[];
        for (let i = 0; i < ids.length; i++) {
          const p = ps[i]?.result;
          if (!p || p.openedAt === 0 || p.auctionAt !== 0 || Number(p.maturity) > t) continue;
          try {
            const r = await signer!.send(c.swaps!, ImperionSwapsAbi as never, "settle", [BigInt(ids[i]!)]);
            out.push(`swap ${ids[i]} ${r!.hash}`);
          } catch (e) {
            out.push(`swap ${ids[i]} waits: ${short(e)}`);
          }
        }
      }
      if (c.caps) {
        const caps = db.prepare("SELECT id FROM positions WHERE kind = 'cap' AND status = 'open' AND maturity <= ?").all(t) as { id: number }[];
        for (const { id } of caps) {
          try {
            const r = await signer!.send(c.caps, ImperionCapsAbi as never, "settle", [BigInt(id)]);
            out.push(`cap ${id} ${r!.hash}`);
          } catch (e) {
            out.push(`cap ${id} waits: ${short(e)}`);
          }
        }
      }
      return { detail: out.join("; ") || "nothing due" };
    },
  };
}

/** Starts auctions at once; liquidates once an auction is `minProgress` (WAD share) along, so anyone willing to take a
 *  smaller discount has had the chance first. */
export function liquidationKeeper(pub: Pub, signer: Signer | null, db: DB, c: Contracts, usdg: `0x${string}`, minProgress = 3n * 10n ** 17n, everyMs = 30_000): Keeper {
  let approved = false;
  return {
    name: "liquidate",
    everyMs,
    on: !!signer && !!c.swaps,
    async run() {
      const ids = openSwaps(db);
      if (!ids.length) return { detail: "no open swaps" };
      const calls = ids.flatMap((id) => [
        { address: c.swaps!, abi: ImperionSwapsAbi, functionName: "healthy", args: [BigInt(id)] },
        { address: c.swaps!, abi: ImperionSwapsAbi, functionName: "position", args: [BigInt(id)] },
        { address: c.swaps!, abi: ImperionSwapsAbi, functionName: "auctionProgress", args: [BigInt(id)] },
      ]);
      const r = (await pub.multicall({ contracts: calls as never, allowFailure: true })) as { status: string; result?: unknown }[];
      const t = await now(pub);
      const out: string[] = [];
      for (let i = 0; i < ids.length; i++) {
        const healthy = r[3 * i]?.result as boolean | undefined;
        const p = r[3 * i + 1]?.result as { auctionAt: number; maturity: number; openedAt: number } | undefined;
        const progress = (r[3 * i + 2]?.result as bigint | undefined) ?? 0n;
        if (!p || p.openedAt === 0) continue;
        try {
          if (p.auctionAt === 0 && (healthy === false || t >= Number(p.maturity) + 86_400)) {
            const x = await signer!.send(c.swaps!, ImperionSwapsAbi as never, "startAuction", [BigInt(ids[i]!)]);
            out.push(`auction ${ids[i]} ${x!.hash}`);
          } else if (p.auctionAt !== 0 && progress >= minProgress) {
            if (!approved) {
              await signer!.send(usdg, Erc20Abi as never, "approve", [c.swaps!, maxUint256]);
              approved = true;
            }
            const bal = (await pub.readContract({ address: usdg, abi: Erc20Abi, functionName: "balanceOf", args: [signer!.address] })) as bigint;
            const x = await signer!.send(c.swaps!, ImperionSwapsAbi as never, "liquidate", [BigInt(ids[i]!), bal]);
            out.push(`liquidated ${ids[i]} ${x!.hash}`);
          }
        } catch (e) {
          out.push(`${ids[i]}: ${short(e)}`);
        }
      }
      return { detail: out.join("; ") || "all healthy" };
    },
  };
}

export function stopKeeper(pub: Pub, signer: Signer | null, db: DB, c: Contracts, everyMs = 60_000): Keeper {
  return {
    name: "stop",
    everyMs,
    on: !!signer && !!c.swaps,
    async run() {
      const ids = openSwaps(db);
      if (!ids.length) return { detail: "no open swaps" };
      const calls = ids.flatMap((id) => [
        { address: c.swaps!, abi: ImperionSwapsAbi, functionName: "closeValue", args: [BigInt(id)] },
        { address: c.swaps!, abi: ImperionSwapsAbi, functionName: "position", args: [BigInt(id)] },
      ]);
      const r = (await pub.multicall({ contracts: calls as never, allowFailure: true })) as { status: string; result?: unknown }[];
      const t = await now(pub);
      const out: string[] = [];
      for (let i = 0; i < ids.length; i++) {
        const cv = r[2 * i]?.result as readonly [bigint, bigint, bigint, bigint] | undefined;
        const p = r[2 * i + 1]?.result as { lossLimit: bigint; maturity: number; openedAt: number } | undefined;
        if (!cv || !p || p.openedAt === 0 || Number(p.maturity) <= t) continue;
        const loss = -(cv[0] + cv[1] - cv[2]);
        if (loss < p.lossLimit) continue;
        try {
          const x = await signer!.send(c.swaps!, ImperionSwapsAbi as never, "stop", [BigInt(ids[i]!)]);
          out.push(`stopped ${ids[i]} ${x!.hash}`);
        } catch (e) {
          out.push(`${ids[i]}: ${short(e)}`);
        }
      }
      return { detail: out.join("; ") || "no loss limit reached" };
    },
  };
}

export function ordersKeeper(pub: Pub, signer: Signer | null, db: DB, c: Contracts, everyMs = 15_000): Keeper {
  return {
    name: "orders",
    everyMs,
    on: !!signer && !!c.orders,
    async run() {
      const t = await now(pub);
      const ids = (db.prepare("SELECT id FROM orders WHERE status = 'open' AND expiry >= ? ORDER BY id").all(t) as { id: number }[]).map((x) => x.id);
      if (!ids.length) return { detail: "no open orders" };
      const r = (await pub.multicall({ contracts: ids.map((id) => ({ address: c.orders!, abi: ImperionOrdersAbi, functionName: "ready", args: [BigInt(id)] })) as never, allowFailure: true })) as { status: string; result?: readonly [boolean, bigint] }[];
      const out: string[] = [];
      for (let i = 0; i < ids.length; i++) {
        if (!r[i]?.result?.[0]) continue;
        try {
          const x = await signer!.send(c.orders!, ImperionOrdersAbi as never, "execute", [BigInt(ids[i]!)]);
          out.push(`order ${ids[i]} ${x!.hash}`);
        } catch (e) {
          out.push(`order ${ids[i]}: ${short(e)}`);
        }
      }
      return { detail: out.join("; ") || `${ids.length} open, none at its limit` };
    },
  };
}

/** Rebalances each vault when its idle USDG is more than 2% of its value away from the idle target. */
export function vaultKeeper(pub: Pub, signer: Signer | null, c: Contracts, usdg: `0x${string}`, everyMs = 30 * 60_000): Keeper {
  return {
    name: "vaults",
    everyMs,
    on: !!signer && c.vaults.length > 0,
    async run() {
      const out: string[] = [];
      for (const v of c.vaults) {
        const [total, idleBps, idle] = (await pub.multicall({ contracts: [{ address: v, abi: ImperionVaultAbi, functionName: "totalAssets" }, { address: v, abi: ImperionVaultAbi, functionName: "idleBps" }, { address: usdg, abi: Erc20Abi, functionName: "balanceOf", args: [v] }] as never, allowFailure: false })) as [bigint, number, bigint];
        const want = (total * BigInt(idleBps)) / 10_000n;
        const off = idle > want ? idle - want : want - idle;
        if (total === 0n || off * 50n < total) continue;
        try {
          const r = await signer!.send(v, ImperionVaultAbi as never, "rebalance");
          out.push(`${v.slice(0, 10)} ${r!.hash}`);
        } catch (e) {
          out.push(`${v.slice(0, 10)}: ${short(e)}`);
        }
      }
      return { detail: out.join("; ") || "vaults on target" };
    },
  };
}
