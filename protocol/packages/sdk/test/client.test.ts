import { describe, expect, it } from "vitest";
import { decodeFunctionData } from "viem";
import { Imperion, EngineError } from "../src/client.js";
import { formatFixed, parseFixed, formatRate, parseRate, formatUsdg, parseUsdg } from "../src/format.js";
import { ImperionSwapsAbi } from "../src/imperion-abis.js";
import { USDG } from "../src/addresses.js";

const SWAPS = "0x00000000000000000000000000000000000000a1" as const;
const WALLET = "0x00000000000000000000000000000000000000b2" as const;
const POOL = ("0x" + "77".repeat(32)) as `0x${string}`;

describe("formatting without floats", () => {
  it("round-trips exact amounts", () => {
    expect(formatUsdg(1_234_567_891n)).toBe("1234.56");
    expect(formatFixed(1_234_567_891n, 6)).toBe("1234.567891");
    expect(parseUsdg("0.05")).toBe(50_000n);
    expect(parseUsdg("1000")).toBe(1_000_000_000n);
    expect(() => parseUsdg("0.0000001")).toThrow();
    expect(() => parseUsdg("1e3")).toThrow();
    expect(parseFixed("-2.5", 18)).toBe(-2_500_000_000_000_000_000n);
    expect(formatRate(42_500_000_000_000_000n)).toBe("4.25%");
    expect(parseRate("4.25%")).toBe(42_500_000_000_000_000n);
  });
});

describe("the client", () => {
  const routes: Record<string, unknown> = {
    "/api/board": { at: 1, block: "2", window: 21600, rows: [] },
    "/api/contracts": { contracts: { swaps: SWAPS } },
    "/api/quote/lock?market=0xabc&term=30&wallet=0xdef": { available: false, reason: "not deployed" },
  };
  const asked: string[] = [];
  const fetchFn = (async (url: string) => {
    const path = url.replace("http://engine.test", "");
    asked.push(path);
    const body = routes[path];
    return new Response(JSON.stringify(body ?? { error: "not found" }), { status: body ? 200 : 404 });
  }) as typeof fetch;
  const chain = { readContract: async ({ functionName }: { functionName: string }) => (functionName === "allowance" ? 0n : 0n) };
  const a = new Imperion({ engineUrl: "http://engine.test/api", fetch: fetchFn, client: chain as never });

  it("reads the engine and turns errors into EngineError", async () => {
    expect((await a.board()).window).toBe(21600);
    expect((await a.quoteLock({ market: "0xabc", term: 30n * 86_400n, wallet: "0xdef" })).available).toBe(false);
    expect(asked).toContain("/api/quote/lock?market=0xabc&term=30&wallet=0xdef");
    await expect(a.market("0xnope")).rejects.toBeInstanceOf(EngineError);
    await expect(new Imperion({ engineUrl: "", client: chain as never }).board()).rejects.toThrow(/engineUrl/);
    expect(new Imperion({ client: chain as never }).engineUrl).toBe("https://imperion.example/api/engine");
  });

  it("prepares a lock as an approval and an open linked to the loan", async () => {
    const txs = await a.prepareLock({ pool: POOL, notional: 100_000_000_000n, margin: 2_000_000_000n, maxFee: 20_000_000n, limitRate: 50_000_000_000_000_000n, wallet: WALLET, autoRoll: true, deadline: 99n });
    expect(txs).toHaveLength(2);
    expect(txs[0]!.to).toBe(USDG);
    expect(txs[1]!.to).toBe(SWAPS);
    expect(txs[1]!.chainId).toBe(4663);
    const d = decodeFunctionData({ abi: ImperionSwapsAbi, data: txs[1]!.data });
    expect(d.functionName).toBe("open");
    const p = (d.args as unknown as [{ payFixed: boolean; linkLoan: boolean; autoRoll: boolean; recipient: string; notional: bigint }])[0];
    expect(p.payFixed && p.linkLoan && p.autoRoll).toBe(true);
    expect(p.recipient.toLowerCase()).toBe(WALLET);
    expect(p.notional).toBe(100_000_000_000n);
  });

  it("calls fetch bare, as a browser's fetch demands", async () => {
    // a browser's fetch throws "Illegal invocation" when it is called as a method of anything but its window
    const strict = function (this: unknown, url: string) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      return fetchFn(url);
    } as unknown as typeof fetch;
    const b = new Imperion({ engineUrl: "http://engine.test/api", fetch: strict, client: chain as never });
    expect((await b.board()).window).toBe(21600);
  });

  it("says plainly when a contract is not deployed", async () => {
    const b = new Imperion({ engineUrl: "http://engine.test/api", fetch: fetchFn, client: chain as never, contracts: { swaps: null } });
    await expect(b.prepareSettle(1n)).rejects.toThrow(/not deployed/);
  });

  it("builds pool ids from days or seconds alike", () => {
    expect(a.poolId(("0x" + "11".repeat(32)) as `0x${string}`, "borrow", 30)).toBe(a.poolId(("0x" + "11".repeat(32)) as `0x${string}`, "borrow", 30n * 86_400n));
    expect(a.poolId(("0x" + "11".repeat(32)) as `0x${string}`, "supply", 180)).toBe(a.poolId(("0x" + "11".repeat(32)) as `0x${string}`, "supply", 180n * 86_400n));
  });

  it("asks for 180 days and refuses a term Imperion does not run", async () => {
    await a.quoteEarn({ market: "0xabc", term: 180, amount: 1n }).catch(() => {});
    expect(asked).toContain("/api/quote/earn?market=0xabc&term=180&amount=1");
    await a.quoteCap({ market: "0xabc", term: 180n * 86_400n, notional: 1n, strike: 2n }).catch(() => {});
    expect(asked).toContain("/api/quote/cap?market=0xabc&term=180&notional=1&strike=2");
    const before = asked.length;
    expect(() => a.quoteLock({ market: "0xabc", term: 365, notional: 1n })).toThrow(/7, 30, 90 or 180/);
    expect(() => a.poolId(("0x" + "11".repeat(32)) as `0x${string}`, "borrow", 45)).toThrow(RangeError);
    expect(asked.length).toBe(before);
  });
});
