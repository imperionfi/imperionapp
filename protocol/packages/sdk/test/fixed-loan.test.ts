import { describe, expect, it } from "vitest";
import { decodeFunctionData, maxUint256 } from "viem";
import { Imperion } from "../src/client.js";
import { Erc20Abi, MorphoAbi } from "../src/abis.js";
import { ImperionSwapsAbi } from "../src/imperion-abis.js";
import { MORPHO, USDG } from "../src/addresses.js";
import { WAD } from "../src/morpho.js";
import { initialMargin, poolId } from "../src/terms.js";
import { gasWithRoom } from "../src/gas.js";
import { collateralFor, collateralValue, dropToLiquidation, ltvOf, maxBorrow, safeBorrow, safeLtv, withSlip, ORACLE_PRICE_SCALE } from "../src/fixed-loan.js";

const SWAPS = "0x00000000000000000000000000000000000000a1" as const;
const WALLET = "0x00000000000000000000000000000000000000b2" as const;
const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec" as const;
const ORACLE = "0x00000000000000000000000000000000000000c3" as const;
const IRM = "0x2bd3d5965b26b51814ac95127b2b80dd6ccc0fa1" as const;
const MARKET = ("0x" + "8b".repeat(32)) as `0x${string}`;
const LLTV = 625_000_000_000_000_000n;
// 180.123456 USDG (6 decimals) for one NVDA (18 decimals), on Morpho's 1e36 scale
const PRICE = 180_123_456n * 10n ** 18n;
const COLL = 3_333_333_333_333_333_333n;

describe("a Morpho loan's health, in exact integers", () => {
  it("values collateral and bounds the loan the way Morpho rounds", () => {
    expect(ORACLE_PRICE_SCALE).toBe(10n ** 36n);
    expect(collateralValue(COLL, PRICE)).toBe(600_411_519n);
    expect(maxBorrow(COLL, PRICE, LLTV)).toBe(375_257_199n);
    expect(safeLtv(LLTV)).toBe(500_000_000_000_000_000n);
    expect(safeLtv(770_000_000_000_000_000n)).toBe(616_000_000_000_000_000n);
    expect(safeBorrow(COLL, PRICE, LLTV)).toBe(300_205_759n);
    expect(safeBorrow(COLL, PRICE, LLTV)).toBeLessThan(maxBorrow(COLL, PRICE, LLTV));
  });

  it("rounds an LTV up and the collateral needed up, never in the loan's favour", () => {
    expect(ltvOf(250_000_001n, COLL, PRICE)).toBe(416_381_087_119_016_450n);
    expect(ltvOf(1n, 0n, PRICE)).toBeNull();
    const need = collateralFor(250_000_001n, PRICE, LLTV);
    expect(need).toBe(2_775_873_909_503_490_762n);
    expect(safeBorrow(need, PRICE, LLTV)).toBe(250_000_001n);
    expect(safeBorrow(need - 1n, PRICE, LLTV)).toBe(250_000_000n);
    expect(() => collateralFor(1n, 0n, LLTV)).toThrow(RangeError);
  });

  it("says how far the price can fall, and pads a quoted rate", () => {
    expect(dropToLiquidation(416_381_087_119_016_450n, LLTV)).toBe(333_790_260_609_573_680n);
    expect(dropToLiquidation(LLTV, LLTV)).toBe(0n);
    expect(dropToLiquidation(LLTV + 1n, LLTV)).toBe(0n);
    expect(withSlip(50_000_000_000_000_000n, true)).toBe(51_500_000_000_000_000n);
    expect(withSlip(50_000_000_000_000_000n, false)).toBe(48_500_000_000_000_000n);
    expect(withSlip(5n, false)).toBe(0n);
  });
});

interface World {
  allowance?: bigint;
  held?: bigint;
  usdgHeld?: bigint;
  position?: [bigint, bigint, bigint];
  loanToken?: string;
  quote?: Record<string, unknown> | null;
  supplied?: bigint;
}

const POOL = poolId(MARKET, "borrow", 30n * 86_400n);
const BORROW = 400_000_000n; // 400 USDG
const TEN = 10n * 10n ** 18n; // 10 NVDA, worth 1,801.23456 USDG
const MARGIN = initialMargin(BORROW, 30n * 86_400n);
const QUOTE = { available: true, pool: POOL, lockedRate: "165000000000000000", fee: "65754", lockedCost: "5490411", initialMargin: MARGIN.toString(), todayApr: "162000000000000000", costAtToday: "5326027" };
const NO_RATE = { available: false, reason: "NoLiquidity()", initialMargin: MARGIN.toString(), todayApr: "162000000000000000", costAtToday: "5326027" };

function world(w: World = {}) {
  const asked: string[] = [];
  const reads: string[] = [];
  const fetchFn = (async (url: string) => {
    const path = url.replace("http://engine.test/api", "");
    asked.push(path);
    if (path === "/contracts") return new Response(JSON.stringify({ contracts: { swaps: SWAPS } }));
    if (path.startsWith("/quote/lock")) return w.quote === null ? new Response("{}", { status: 502 }) : new Response(JSON.stringify(w.quote ?? QUOTE));
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  }) as typeof fetch;
  const supplied = w.supplied ?? 200_000_000_000n;
  const chain = {
    getBlock: async () => ({ number: 9n, timestamp: 2_000n }),
    readContract: async ({ address, functionName, args }: { address: string; functionName: string; args: unknown[] }) => {
      reads.push(functionName);
      if (functionName === "idToMarketParams") return [w.loanToken ?? USDG, NVDA, ORACLE, IRM, LLTV];
      if (functionName === "market") return [supplied, 199_000_000_000_000_000n, 135_000_000_000n, 134_000_000_000_000_000n, 1_000n, 0n];
      if (functionName === "position") return w.position ?? [0n, 0n, 0n];
      if (functionName === "price") return PRICE;
      if (functionName === "borrowRateView") return 5_000_000_000n;
      if (functionName === "balanceOf") return address === USDG ? (w.usdgHeld ?? 0n) : (w.held ?? TEN);
      if (functionName === "allowance") return w.allowance ?? 0n;
      throw new Error(`unexpected read ${functionName} ${String(args)}`);
    },
  };
  return { a: new Imperion({ engineUrl: "http://engine.test/api", fetch: fetchFn, client: chain as never }), asked, reads };
}

const input = { market: MARKET, collateral: TEN, borrow: BORROW, term: 30, wallet: WALLET, deadline: 99n } as const;

describe("prepareFixedLoan", () => {
  it("returns approve, supplyCollateral, borrow, approve, lock in order, with the exact amounts", async () => {
    const { a, asked } = world();
    const r = await a.prepareFixedLoan(input);
    expect(r.calls.map((c) => c.step)).toEqual(["approve", "supplyCollateral", "borrow", "approve", "lock"]);
    expect(r.calls.map((c) => c.to)).toEqual([NVDA, MORPHO.blue, MORPHO.blue, USDG, SWAPS]);
    expect(r.calls.every((c) => c.chainId === 4663 && c.value === 0n)).toBe(true);
    expect(r.fixed).toBe(true);
    expect(asked).toContain(`/quote/lock?market=${MARKET}&term=30&notional=400000000`);

    const approve = decodeFunctionData({ abi: Erc20Abi, data: r.calls[0]!.data });
    expect(approve.functionName).toBe("approve");
    expect(approve.args).toEqual([MORPHO.blue, maxUint256].map((x) => (typeof x === "string" ? expect.stringMatching(new RegExp(x, "i")) : x)));

    const supply = decodeFunctionData({ abi: MorphoAbi, data: r.calls[1]!.data });
    expect(supply.functionName).toBe("supplyCollateral");
    const [sp, sAssets, sOnBehalf, sData] = supply.args as unknown as [{ loanToken: string; collateralToken: string; oracle: string; irm: string; lltv: bigint }, bigint, string, string];
    expect([sp.loanToken, sp.collateralToken, sp.oracle, sp.irm].map((x) => x.toLowerCase())).toEqual([USDG, NVDA, ORACLE, IRM]);
    expect(sp.lltv).toBe(LLTV);
    expect(sAssets).toBe(TEN);
    expect(sOnBehalf.toLowerCase()).toBe(WALLET);
    expect(sData).toBe("0x");

    const borrow = decodeFunctionData({ abi: MorphoAbi, data: r.calls[2]!.data });
    expect(borrow.functionName).toBe("borrow");
    const [, bAssets, bShares, bOnBehalf, bReceiver] = borrow.args as unknown as [unknown, bigint, bigint, string, string];
    expect([bAssets, bShares]).toEqual([BORROW, 0n]);
    expect([bOnBehalf.toLowerCase(), bReceiver.toLowerCase()]).toEqual([WALLET, WALLET]);

    const usdgApprove = decodeFunctionData({ abi: Erc20Abi, data: r.calls[3]!.data });
    expect((usdgApprove.args as unknown as [string])[0].toLowerCase()).toBe(SWAPS);

    const open = decodeFunctionData({ abi: ImperionSwapsAbi, data: r.calls[4]!.data });
    expect(open.functionName).toBe("open");
    const p = (open.args as unknown as [{ pool: string; payFixed: boolean; linkLoan: boolean; notional: bigint; margin: bigint; limitRate: bigint; recipient: string; deadline: bigint; autoRoll: boolean }])[0];
    expect(p.pool).toBe(POOL);
    expect(p.payFixed && p.linkLoan).toBe(true);
    expect(p.autoRoll).toBe(false);
    expect(p.notional).toBe(BORROW); // the lock covers exactly what is borrowed
    expect(p.margin).toBe(4_087_672n);
    expect(p.limitRate).toBe(167_650_000_000_000_000n); // 16.5% plus 1% of it plus 0.1 point
    expect(p.recipient.toLowerCase()).toBe(WALLET);
    expect(p.deadline).toBe(99n);
  });

  it("reports the loan's figures in exact units", async () => {
    const r = await world().a.prepareFixedLoan(input);
    expect(r.term).toBe(30);
    expect(r.collateral).toEqual({ token: NVDA, added: TEN, total: TEN, price: PRICE, value: 1_801_234_560n });
    expect(r.debt).toEqual({ before: 0n, borrow: BORROW, after: BORROW });
    expect(r.ltv).toBe(222_069_911_871_999_614n);
    expect(r.lltv).toBe(LLTV);
    expect(r.safeLtv).toBe(500_000_000_000_000_000n);
    expect(r.safeBorrow).toBe(900_617_280n);
    expect(r.liquidity).toBe(65_000_000_000n); // interest accrues to both sides, so what is free does not change
    expect(r.floating).toEqual({ apr: 162_000_000_000_000_000n, cost: 5_326_027n });
    expect(r.lock).toEqual({ available: true, reason: null, pool: POOL, rate: 165_000_000_000_000_000n, maxRate: 167_650_000_000_000_000n, fee: 65_754n, margin: 4_087_672n, cost: 5_490_411n });
  });

  it("skips the approvals the wallet has already given", async () => {
    const r = await world({ allowance: maxUint256 }).a.prepareFixedLoan(input);
    expect(r.calls.map((c) => c.step)).toEqual(["supplyCollateral", "borrow", "lock"]);
  });

  it("borrows against collateral already posted without a supply step, and counts the debt already owed with its interest", async () => {
    const shares = 50_000_000_000_000n;
    const r = await world({ position: [0n, shares, TEN] }).a.prepareFixedLoan({ ...input, collateral: 0n });
    expect(r.calls.map((c) => c.step)).toEqual(["borrow", "approve", "lock"]);
    expect(r.debt).toEqual({ before: 50_373_387n, borrow: BORROW, after: 450_373_387n });
    expect(r.collateral.total).toBe(TEN);
    expect(r.ltv).toBe(250_035_945_901_459_941n);
  });

  it("never fakes a rate: with no quote the calls are empty and the reason is passed on", async () => {
    const r = await world({ quote: NO_RATE }).a.prepareFixedLoan(input);
    expect(r.calls).toEqual([]);
    expect(r.fixed).toBe(false);
    expect(r.lock).toEqual({ available: false, reason: "NoLiquidity()", pool: null, rate: null, maxRate: null, fee: null, margin: null, cost: null });
    expect(r.floating.apr).toBe(162_000_000_000_000_000n);
    expect(r.ltv).toBe(222_069_911_871_999_614n);
  });

  it("borrows only when that is asked for, and then never adds a lock", async () => {
    const none = await world({ quote: NO_RATE }).a.prepareFixedLoan({ ...input, borrowOnly: true });
    expect(none.calls.map((c) => c.step)).toEqual(["approve", "supplyCollateral", "borrow"]);
    expect(none.fixed).toBe(false);
    expect(none.lock.available).toBe(false);
    const quoted = await world().a.prepareFixedLoan({ ...input, borrowOnly: true });
    expect(quoted.calls.map((c) => c.step)).toEqual(["approve", "supplyCollateral", "borrow"]);
    expect(quoted.fixed).toBe(false);
    const down = await world({ quote: null }).a.prepareFixedLoan({ ...input, borrowOnly: true });
    expect(down.calls).toHaveLength(3);
    expect(down.lock.reason).toBe("the engine did not answer");
    expect(down.floating).toEqual({ apr: null, cost: null });
    await expect(world({ quote: null }).a.prepareFixedLoan(input)).rejects.toThrow(/502/);
  });

  it("refuses a loan past the safe LTV, to the unit", async () => {
    const at = await world().a.prepareFixedLoan({ ...input, borrow: 900_617_280n, borrowOnly: true });
    expect(at.ltv).toBeLessThanOrEqual(at.safeLtv);
    expect(at.debt.after).toBe(at.safeBorrow);
    await expect(world().a.prepareFixedLoan({ ...input, borrow: 900_617_281n, borrowOnly: true })).rejects.toThrow(/safely borrows at most 900617280/);
    await expect(world({ position: [0n, 50_000_000_000_000n, 0n] }).a.prepareFixedLoan({ ...input, borrow: 900_617_280n - 50_373_387n + 1n, borrowOnly: true })).rejects.toThrow(RangeError);
    await expect(world().a.prepareFixedLoan({ ...input, collateral: 0n })).rejects.toThrow(/at most 0 USDG/);
  });

  it("refuses what cannot work before any call is built", async () => {
    await expect(world().a.prepareFixedLoan({ ...input, borrow: 0n })).rejects.toThrow(/more than zero/);
    await expect(world().a.prepareFixedLoan({ ...input, term: 45 })).rejects.toThrow(/7, 30, 90 or 180/);
    await expect(world({ loanToken: NVDA }).a.prepareFixedLoan(input)).rejects.toThrow(/not a Morpho USDG market/);
    await expect(world({ held: TEN - 1n }).a.prepareFixedLoan(input)).rejects.toThrow(/holds 9999999999999999999 units/);
    await expect(world({ supplied: 135_000_000_000n + 399_999_999n }).a.prepareFixedLoan(input)).rejects.toThrow(/can lend 399999999 USDG units/);
    await expect(world().a.prepareFixedLoan({ ...input, margin: 4_087_671n })).rejects.toThrow(/at least 4087672/);
    // the margin and fee come out of the borrowed USDG: a loan smaller than its own margin cannot be locked
    await expect(world().a.prepareFixedLoan({ ...input, margin: BORROW })).rejects.toThrow(/more than the wallet will hold/);
    expect((await world({ usdgHeld: 1_000_000n }).a.prepareFixedLoan({ ...input, margin: BORROW })).fixed).toBe(true);
  });

  it("reads what a loan starts from, with or without a wallet", async () => {
    const shares = 50_000_000_000_000n;
    const mine = await world({ position: [0n, shares, TEN], usdgHeld: 7n }).a.readLoanMarket(MARKET, WALLET);
    expect(mine).toEqual({ market: MARKET, params: { loanToken: USDG, collateralToken: NVDA, oracle: ORACLE, irm: IRM, lltv: LLTV }, price: PRICE, liquidity: 65_000_000_000n, posted: TEN, debt: 50_373_387n, held: TEN, usdgHeld: 7n, at: 2_000n });
    const w = world();
    const anyone = await w.a.readLoanMarket(MARKET);
    expect([anyone.posted, anyone.debt, anyone.held, anyone.usdgHeld]).toEqual([0n, 0n, 0n, 0n]);
    expect(w.reads).not.toContain("position");
    expect(w.reads).not.toContain("balanceOf");
    await expect(world({ loanToken: NVDA }).a.readLoanMarket(MARKET)).rejects.toThrow(/not a Morpho USDG market/);
  });

  it("uses the term asked for, and renews when asked", async () => {
    const { a, asked } = world({ quote: { ...QUOTE, pool: poolId(MARKET, "borrow", 180n * 86_400n), initialMargin: initialMargin(BORROW, 180n * 86_400n).toString() } });
    const r = await a.prepareFixedLoan({ ...input, term: 180, autoRoll: true });
    expect(asked.some((p) => p.includes("term=180"))).toBe(true);
    const p = (decodeFunctionData({ abi: ImperionSwapsAbi, data: r.calls.at(-1)!.data }).args as unknown as [{ pool: string; autoRoll: boolean; margin: bigint }])[0];
    expect(p.pool).toBe(poolId(MARKET, "borrow", 180n * 86_400n));
    expect(p.autoRoll).toBe(true);
    expect(p.margin).toBe(initialMargin(BORROW, 180n * 86_400n));
    // with no deadline given the lock is good for half an hour on the chain's clock (block time 2000), not this computer's
    const open = (await world().a.prepareFixedLoan({ ...input, deadline: undefined })).calls.at(-1)!;
    expect((decodeFunctionData({ abi: ImperionSwapsAbi, data: open.data }).args as unknown as [{ deadline: bigint }])[0].deadline).toBe(3_800n);
    expect(WAD).toBe(10n ** 18n);
  });
});

describe("gas for a call sent on its own", () => {
  it("gives an estimate room for the dearest block the call can land in", () => {
    // the 30 day lock traced on the fork: estimated in the borrow's own second, mined when the oracle writes too
    expect(gasWithRoom(520_848n)).toBe(711_060n);
    expect(gasWithRoom(520_848n)).toBeGreaterThan(587_255n);
    expect(gasWithRoom(0n)).toBe(60_000n);
  });

  it("gasFor estimates from the wallet against the chain as it is, and passes a revert on", async () => {
    const seen: unknown[] = [];
    const chain = { estimateGas: async (q: unknown) => (seen.push(q), 520_848n) };
    const a = new Imperion({ engineUrl: "http://engine.test/api", client: chain as never });
    expect(await a.gasFor({ to: SWAPS, data: "0x12" }, WALLET)).toBe(711_060n);
    expect(seen).toEqual([{ account: WALLET, to: SWAPS, data: "0x12", value: 0n }]);
    const dead = new Imperion({ engineUrl: "http://engine.test/api", client: { estimateGas: async () => Promise.reject(new Error("NoLoan(0)")) } as never });
    await expect(dead.gasFor({ to: SWAPS, data: "0x12", value: 0n }, WALLET)).rejects.toThrow("NoLoan(0)");
  });
});
