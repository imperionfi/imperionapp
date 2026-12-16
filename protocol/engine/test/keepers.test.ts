import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { burnKeeper } from "../src/keepers/burn.js";
import { settleKeeper, liquidationKeeper, stopKeeper, ordersKeeper, vaultKeeper, pokeKeeper } from "../src/keepers/desk.js";
import type { Signer } from "../src/keepers/wallet.js";
import { openDb } from "../src/db.js";
import { loadConfig } from "../src/config.js";

function fakes(reads: Record<string, unknown>, multi: (fn: string, args: unknown[]) => unknown = () => null) {
  const sent: string[] = [];
  const pub = {
    readContract: async ({ functionName }: { functionName: string }) => reads[functionName],
    multicall: async ({ contracts, allowFailure }: { contracts: { functionName: string; args?: unknown[] }[]; allowFailure?: boolean }) => contracts.map((c) => (allowFailure === false ? multi(c.functionName, c.args ?? []) : { status: "success", result: multi(c.functionName, c.args ?? []) })),
    getBlock: async () => ({ timestamp: 1_000_000n }),
  } as unknown as PublicClient;
  const signer: Signer = { address: "0x0000000000000000000000000000000000000001", send: async (_a, _abi, fn, args) => (sent.push(`${fn}${args?.length ? `(${String(args[0])})` : ""}`), { hash: "0xabc", ok: true, gasWei: 1n }) };
  return { pub, signer, sent };
}

const POT = "0x00000000000000000000000000000000000000a1";
const SPL = "0x00000000000000000000000000000000000000a2";
const C = { ...loadConfig({}).contracts, swaps: "0x00000000000000000000000000000000000000c1" as `0x${string}`, caps: "0x00000000000000000000000000000000000000c2" as `0x${string}`, orders: "0x00000000000000000000000000000000000000c3" as `0x${string}`, rates: "0x00000000000000000000000000000000000000c4" as `0x${string}`, vaults: ["0x00000000000000000000000000000000000000c5" as `0x${string}`] };

function dbWith() {
  const db = openDb(":memory:");
  const ins = db.prepare("INSERT INTO positions (kind, id, owner, pool, pay_fixed, earn, notional, rate, fee, margin, opened_block, opened_at, maturity, status) VALUES (?,?,?,?,1,0,'1','1','1','1',1,1,?, ?)");
  ins.run("swap", 1, "0xa", "0xp", null, "open");
  ins.run("swap", 2, "0xa", "0xp", null, "open");
  ins.run("swap", 3, "0xa", "0xp", null, "ended");
  ins.run("cap", 7, "0xa", "0xp", 999_999, "open");
  ins.run("cap", 8, "0xa", "0xp", 2_000_000, "open");
  db.prepare("INSERT INTO orders (id, owner, pool, kind, pay_fixed, notional, limit_rate, expiry, status, placed_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(5, "0xa", "0xp", 0, 1, "1", "1", 2_000_000, "open", 1);
  db.prepare("INSERT INTO orders (id, owner, pool, kind, pay_fixed, notional, limit_rate, expiry, status, placed_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(6, "0xa", "0xp", 0, 1, "1", "1", 10, "open", 1);
  return db;
}

describe("burn keeper", () => {
  it("waits until the token is set", async () => {
    const f = fakes({ token: "0x0000000000000000000000000000000000000000" });
    const r = await burnKeeper(f.pub, f.signer, POT, SPL).run();
    expect(r?.detail).toMatch(/not set/);
    expect(f.sent).toEqual([]);
  });
  it("sweeps when there is something to divide and burns when the pot is ready", async () => {
    const f = fakes({ token: "0x00000000000000000000000000000000000000b1", undivided: 5n, escrow: "0x00000000000000000000000000000000000000e1", balanceOf: 0n, preview: [10n ** 15n, 0n, true, 0n] });
    const r = await burnKeeper(f.pub, f.signer, POT, SPL).run();
    expect(f.sent).toEqual(["sweep", "burn(0)"]);
    expect(r?.tx).toBe("0xabc");
  });
  it("skips the sweep inside the hour when nothing waits, and does not burn early", async () => {
    let t = 10_000_000;
    const f = fakes({ token: "0x00000000000000000000000000000000000000b1", undivided: 0n, escrow: "0x00000000000000000000000000000000000000e1", balanceOf: 0n, preview: [10n ** 15n, 999n, false, 0n] });
    const k = burnKeeper(f.pub, f.signer, POT, SPL, 1, () => t);
    await k.run();
    t += 30 * 60_000;
    await k.run();
    expect(f.sent).toEqual(["sweep"]);
  });
  it("is off without a key or addresses", () => {
    const f = fakes({});
    expect(burnKeeper(f.pub, null, POT, SPL).on).toBe(false);
    expect(burnKeeper(f.pub, f.signer, null, SPL).on).toBe(false);
  });
});

describe("desk keepers", () => {
  it("settles matured swaps and caps, nothing else", async () => {
    const f = fakes({}, (fn, args) => (fn === "position" ? { openedAt: 1, auctionAt: 0, maturity: args[0] === 1n ? 999_000 : 2_000_000 } : null));
    const r = await settleKeeper(f.pub, f.signer, dbWith(), C).run();
    expect(f.sent).toEqual(["settle(1)", "settle(7)"]);
    expect(r?.detail).toMatch(/swap 1/);
  });

  it("starts auctions of unhealthy swaps and liquidates once far enough along", async () => {
    const f = fakes({ balanceOf: 5n }, (fn, args) => {
      if (fn === "healthy") return args[0] !== 1n;
      if (fn === "position") return { openedAt: 1, auctionAt: args[0] === 2n ? 900_000 : 0, maturity: 2_000_000 };
      if (fn === "auctionProgress") return args[0] === 2n ? 5n * 10n ** 17n : 0n;
      return null;
    });
    await liquidationKeeper(f.pub, f.signer, dbWith(), C, "0x00000000000000000000000000000000000000d1").run();
    expect(f.sent).toEqual(["startAuction(1)", "approve(0x00000000000000000000000000000000000000c1)", "liquidate(2)"]);
  });

  it("stops swaps whose loss reached their limit", async () => {
    const f = fakes({}, (fn, args) => {
      if (fn === "closeValue") return args[0] === 2n ? [-600n, -500n, 10n, 0n] : [100n, 0n, 10n, 0n];
      if (fn === "position") return { openedAt: 1, maturity: 2_000_000, lossLimit: 1_000n };
      return null;
    });
    await stopKeeper(f.pub, f.signer, dbWith(), C).run();
    expect(f.sent).toEqual(["stop(2)"]);
  });

  it("runs orders whose limit is reached and skips expired ones", async () => {
    const f = fakes({}, (fn, args) => (fn === "ready" ? [args[0] === 5n, 1n] : null));
    await ordersKeeper(f.pub, f.signer, dbWith(), C).run();
    expect(f.sent).toEqual(["execute(5)"]);
  });

  it("rebalances a vault only when its idle share is off target", async () => {
    const on = fakes({}, (fn) => (fn === "totalAssets" ? 1_000_000n : fn === "idleBps" ? 1000 : fn === "balanceOf" ? 500_000n : null));
    await vaultKeeper(on.pub, on.signer, C, "0x00000000000000000000000000000000000000d1").run();
    expect(on.sent).toEqual(["rebalance"]);
    const off = fakes({}, (fn) => (fn === "totalAssets" ? 1_000_000n : fn === "idleBps" ? 1000 : fn === "balanceOf" ? 101_000n : null));
    await vaultKeeper(off.pub, off.signer, C, "0x00000000000000000000000000000000000000d1").run();
    expect(off.sent).toEqual([]);
  });

  it("every desk keeper is off without a key", () => {
    const f = fakes({});
    for (const k of [pokeKeeper(f.pub, null, C), settleKeeper(f.pub, null, dbWith(), C), ordersKeeper(f.pub, null, dbWith(), C)]) expect(k.on).toBe(false);
  });
});

describe("keeper signing", () => {
  it("sends through the configured node, never a default one", () => {
    const cfg = loadConfig({ IMPERION_RPC_URL: "http://127.0.0.1:9", IMPERION_RPC_ONLY: "1" });
    expect(cfg.rpcUrls).toEqual(["http://127.0.0.1:9"]);
  });
});
