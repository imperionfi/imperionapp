import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { decodeFunctionData } from "viem";
import { Imperion, ImperionSwapsAbi, MorphoAbi, MORPHO, USDG, initialMargin } from "imperion-sdk";
import { createServer } from "../src/server.js";

const M = "0x" + "c8".repeat(32);
const SWAPS = "0x00000000000000000000000000000000000000a1";
const WALLET = "0x00000000000000000000000000000000000000b2";
const BOARD = { at: 1, block: "2", window: 21600, rows: [{ id: M, collateral: { token: "0x1", symbol: "USDe", decimals: 18 }, borrowApr: "42000000000000000", supplyApr: "37000000000000000", avgBorrowApr: "41000000000000000", avgSupplyApr: "36000000000000000", avgReady: true, utilization: "900000000000000000", supplied: "265000000000000", borrowed: "238000000000000", realized: { day: "41900000000000000", week: null, month: null } }] };
const LOCK = { market: M, term: 2592000, notional: "250000000000", todayApr: "42000000000000000", avgApr: "41000000000000000", available: true, lockedRate: "42500000000000000", fee: "41095891", lockedCost: "914383563", initialMargin: "2554794521", costAtToday: "863013698" };

let lockAnswer: Record<string, unknown> = LOCK;
const asked: string[] = [];
const fetchFn = (async (url: string) => {
  const u = new URL(url);
  asked.push(u.pathname + u.search);
  const body = u.pathname === "/api/board" ? BOARD : u.pathname === "/api/quote/lock" ? lockAnswer : u.pathname === "/api/contracts" ? { contracts: { swaps: SWAPS } } : u.pathname === "/api/quote/cap" ? { available: false, reason: "Imperion's contracts are not deployed yet" } : null;
  return new Response(JSON.stringify(body ?? { error: "not found" }), { status: body ? 200 : 404 });
}) as typeof fetch;
const chain = { readContract: async () => 0n };

// a wallet with 2,000 USDe and no loan, on a market with an LLTV of 91.5% and USDe at exactly 1 USDG
const COLLATERAL = "0x0000000000000000000000000000000000000001";
const loanChain = {
  getBlock: async () => ({ number: 9n, timestamp: 2_000n }),
  readContract: async ({ functionName }: { functionName: string }) => {
    if (functionName === "idToMarketParams") return [USDG, COLLATERAL, "0x00000000000000000000000000000000000000c3", MORPHO.adaptiveCurveIrm, 915_000_000_000_000_000n];
    if (functionName === "market") return [265_000_000_000_000n, 264_000_000_000_000_000_000n, 238_000_000_000_000n, 237_000_000_000_000_000_000n, 2_000n, 0n];
    if (functionName === "position") return [0n, 0n, 0n];
    if (functionName === "price") return 10n ** 24n;
    if (functionName === "borrowRateView") return 1_300_000_000n;
    if (functionName === "balanceOf") return 2_000n * 10n ** 18n;
    return 0n; // allowance
  },
};

async function connect(node: unknown = chain) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const imperion = new Imperion({ engineUrl: "http://engine.test/api", fetch: fetchFn, client: node as never });
  await createServer({ imperion }).connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  return client;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: any) => JSON.parse((r.content as { text: string }[])[0]!.text);

describe("imperion MCP server", () => {
  it("lists its tools", async () => {
    const c = await connect();
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["burns", "engine_status", "lookback", "market_history", "position", "positions", "prepare_cap", "prepare_close", "prepare_earn", "prepare_fixed_loan", "prepare_lock", "prepare_settings", "quote_cap", "quote_earn", "quote_lock", "rate_board", "rate_curve", "vaults", "wallet_loans"]);
  });

  it("reads the rate board as readable figures", async () => {
    const c = await connect();
    const r = json(await c.callTool({ name: "rate_board", arguments: {} }));
    expect(r.markets[0].borrowNow).toBe("4.2%");
    expect(r.markets[0].borrowAverage).toBe("4.1%");
    expect(r.markets[0].supplied).toBe("265000000 USDG");
  });

  it("quotes a lock with text next to raw units", async () => {
    const c = await connect();
    const r = json(await c.callTool({ name: "quote_lock", arguments: { market: M, notional: "250000" } }));
    expect(r.lockedRateText).toBe("4.25%");
    expect(r.feeText).toBe("41.09 USDG");
    expect(asked.some((p) => p.includes("notional=250000000000"))).toBe(true);
  });

  it("prepares a lock with a rate limit a little above the quote, and sends nothing", async () => {
    const c = await connect();
    const r = json(await c.callTool({ name: "prepare_lock", arguments: { market: M, wallet: WALLET, notional: "250000", margin: "3000" } }));
    expect(r.transactions).toHaveLength(2);
    const d = decodeFunctionData({ abi: ImperionSwapsAbi, data: r.transactions[1].data });
    const p = (d.args as unknown as [{ limitRate: bigint; linkLoan: boolean; margin: bigint }])[0];
    expect(p.linkLoan).toBe(true);
    expect(p.margin).toBe(3_000_000_000n);
    expect(p.limitRate).toBeGreaterThan(42_500_000_000_000_000n);
    expect(p.limitRate).toBeLessThan(44_500_000_000_000_000n);
  });

  it("prepares a fixed loan as ordered calls: approve, supplyCollateral, borrow, approve, lock", async () => {
    const c = await connect(loanChain);
    const borrow = 1_000_000_000n;
    lockAnswer = { ...LOCK, notional: borrow.toString(), pool: new Imperion({ engineUrl: "http://x/api" }).poolId(M as `0x${string}`, "borrow", 30), fee: "164384", lockedCost: "3657534", initialMargin: initialMargin(borrow, 30n * 86_400n).toString(), costAtToday: "3452055" };
    const r = json(await c.callTool({ name: "prepare_fixed_loan", arguments: { market: M, wallet: WALLET, collateral: "1500", borrow: "1000" } }));
    lockAnswer = LOCK;
    expect(asked).toContain(`/api/quote/lock?market=${M}&term=30&notional=1000000000`);
    expect(r.fixed).toBe(true);
    expect(r.calls.map((x: { step: string }) => x.step)).toEqual(["approve", "supplyCollateral", "borrow", "approve", "lock"]);
    expect(r.calls.map((x: { to: string }) => x.to)).toEqual([COLLATERAL, MORPHO.blue, MORPHO.blue, USDG, SWAPS]);
    expect(r.calls.every((x: { value: string; chainId: number }) => x.value === "0" && x.chainId === 4663)).toBe(true);
    const supply = decodeFunctionData({ abi: MorphoAbi, data: r.calls[1].data });
    expect((supply.args as unknown as [unknown, bigint])[1]).toBe(1_500n * 10n ** 18n);
    const b = decodeFunctionData({ abi: MorphoAbi, data: r.calls[2].data });
    expect(b.functionName).toBe("borrow");
    expect((b.args as unknown as [unknown, bigint, bigint])[1]).toBe(borrow);
    const p = (decodeFunctionData({ abi: ImperionSwapsAbi, data: r.calls[4].data }).args as unknown as [{ notional: bigint; linkLoan: boolean; payFixed: boolean; margin: bigint; limitRate: bigint }])[0];
    expect(p.notional).toBe(borrow);
    expect(p.linkLoan && p.payFixed).toBe(true);
    expect(p.margin).toBe(10_219_179n);
    expect(p.limitRate).toBe(43_925_000_000_000_000n);
    expect(r.loan.ltv).toBe("66.66%");
    expect(r.loan.safeLtv).toBe("73.2%");
    expect(r.loan.liquidationLtv).toBe("91.5%");
    expect(r.loan.safeBorrow).toBe("1098 USDG");
    expect(r.loan.collateralAdded).toBe("1500 USDe");
    expect(r.lock.fixedRate).toBe("4.25%");
    expect(r.lock.margin).toBe("10.21 USDG");
    expect(r.floating.rateNow).toBe("4.2%");
  });

  it("gives no calls and no rate when Imperion has no rate yet, and the Morpho loan alone when asked to borrow only", async () => {
    const c = await connect(loanChain);
    lockAnswer = { market: M, term: 2592000, notional: "1000000000", todayApr: "42000000000000000", costAtToday: "3452055", initialMargin: "10219179", available: false, reason: "NoLiquidity()" };
    const r = json(await c.callTool({ name: "prepare_fixed_loan", arguments: { market: M, wallet: WALLET, collateral: "1500", borrow: "1000" } }));
    expect(r.fixed).toBe(false);
    expect(r.calls).toEqual([]);
    expect(r.lock).toEqual({ available: false, reason: "NoLiquidity()", pool: null, fixedRate: null, maxRate: null, fee: null, margin: null, termCost: null });
    expect(r.note).toMatch(/no rate for this loan yet/);
    expect(r.loan.ltv).toBe("66.66%");
    const only = json(await c.callTool({ name: "prepare_fixed_loan", arguments: { market: M, wallet: WALLET, collateral: "1500", borrow: "1000", borrowOnly: true } }));
    lockAnswer = LOCK;
    expect(only.calls.map((x: { step: string }) => x.step)).toEqual(["approve", "supplyCollateral", "borrow"]);
    expect(only.fixed).toBe(false);
    expect(only.note).toMatch(/floats at Morpho's rate/);
  });

  it("refuses a fixed loan past the safe LTV, on a market that is not on the board, and a malformed amount", async () => {
    const c = await connect(loanChain);
    const over = await c.callTool({ name: "prepare_fixed_loan", arguments: { market: M, wallet: WALLET, collateral: "1500", borrow: "1098.000001" } });
    expect(over.isError).toBe(true);
    expect((over.content as { text: string }[])[0]!.text).toMatch(/safely borrows at most 1098000000/);
    const off = await c.callTool({ name: "prepare_fixed_loan", arguments: { market: "0x" + "ab".repeat(32), wallet: WALLET, collateral: "1500", borrow: "1000" } });
    expect((off.content as { text: string }[])[0]!.text).toMatch(/not a live Morpho USDG market/);
    expect((await c.callTool({ name: "prepare_fixed_loan", arguments: { market: M, wallet: WALLET, collateral: "1e3", borrow: "1000" } })).isError).toBe(true);
  });

  it("says why when there is no price", async () => {
    const c = await connect();
    const r = await c.callTool({ name: "prepare_cap", arguments: { market: M, wallet: WALLET, notional: "1000", strike: "6" } });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0]!.text).toMatch(/not deployed/);
  });

  it("quotes and prepares for 180 days, and refuses a term Imperion does not run", async () => {
    const c = await connect();
    await c.callTool({ name: "quote_lock", arguments: { market: M, notional: "250000", term: 180 } });
    expect(asked).toContain(`/api/quote/lock?market=${M}&term=180&notional=250000000000`);
    const r = json(await c.callTool({ name: "prepare_lock", arguments: { market: M, wallet: WALLET, notional: "250000", margin: "15000", term: 180 } }));
    const d = decodeFunctionData({ abi: ImperionSwapsAbi, data: r.transactions[1].data });
    const p = (d.args as unknown as [{ pool: string }])[0];
    expect(p.pool).toBe(new Imperion({ engineUrl: "http://x/api" }).poolId(M as `0x${string}`, "borrow", 180));
    const bad = await c.callTool({ name: "quote_lock", arguments: { market: M, notional: "250000", term: 365 } });
    expect(bad.isError).toBe(true);
  });

  it("refuses malformed amounts", async () => {
    const c = await connect();
    const r = await c.callTool({ name: "quote_lock", arguments: { market: M, notional: "1e6" } });
    expect(r.isError).toBe(true);
  });
});
