import { describe, expect, it } from "vitest";
import { USDG, MORPHO } from "imperion-sdk";
import { openDb } from "../src/db.js";
import { discoverMarkets, knownMarkets, readStates } from "../src/morpho/discover.js";
import { FakeMorpho, OTHER, params } from "./fake-morpho.js";

const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec";
const LOOKALIKE_USDG = "0x00000000000000000000000000000000000000bb";

function client(f: FakeMorpho) {
  return {
    getBlockNumber: async () => f.head,
    readContract: async () => {
      throw new Error("unused");
    },
    multicall: async ({ contracts }: { contracts: { address: string; functionName: string; args?: unknown[] }[] }) =>
      contracts.map((c) => {
        if (c.functionName === "market") return c.args![0] === "0xdead" ? [0n, 0n, 0n, 0n, 0n, 0n] : [1000n, 1000n * 10n ** 6n, 600n, 600n * 10n ** 6n, 5n, 0n];
        if (c.address === NVDA) return { status: "success", result: c.functionName === "decimals" ? 18 : c.functionName === "symbol" ? "NVDA" : "NVIDIA" };
        return { status: "failure", error: new Error("no") };
      }),
  } as never;
}

describe("market discovery", () => {
  it("keeps only markets whose loan token is USDG's own address, across spans the node accepts", async () => {
    const f = new FakeMorpho();
    const a = f.createMarket(300n, params(NVDA));
    f.createMarket(400n, params(NVDA, 860000000000000000n, LOOKALIKE_USDG)); // says USDG, is not
    f.createMarket(25_000_000n, params(OTHER, 860000000000000000n, OTHER));
    const b = f.createMarket(31_000_000n, params("0x0000000000000000000000000000000000000000", 0n));
    const db = openDb(":memory:");
    const found = await discoverMarkets({ db, client: client(f), getLogs: f.getLogs });
    expect(found.map((m) => m.id).sort()).toEqual([a, b].map((x) => x.toLowerCase()).sort());
    expect(f.calls).toBeGreaterThanOrEqual(4); // 31M blocks need at least 4 spans of 10M
    const m = knownMarkets(db).find((x) => x.id === a.toLowerCase())!;
    expect(m.loanToken).toBe(USDG);
    expect(m.collateralSymbol).toBe("NVDA");
    expect(m.collateralDecimals).toBe(18);
    expect(knownMarkets(db).find((x) => x.id === b.toLowerCase())!.collateralSymbol).toBe("none");
  });

  it("resumes from its cursor and finds only what is new", async () => {
    const f = new FakeMorpho();
    f.createMarket(300n, params(NVDA));
    const db = openDb(":memory:");
    await discoverMarkets({ db, client: client(f), getLogs: f.getLogs });
    const c = f.createMarket(f.head + 10n, params(NVDA, 770000000000000000n));
    const again = await discoverMarkets({ db, client: client(f), getLogs: f.getLogs });
    expect(again.map((m) => m.id)).toEqual([c.toLowerCase()]);
    expect(knownMarkets(db)).toHaveLength(2);
  });

  it("splits a range the node refuses for having too many results", async () => {
    const f = new FakeMorpho();
    f.maxResults = 3;
    for (let i = 0; i < 10; i++) f.createMarket(300n + BigInt(i) * 1000n, params(NVDA, BigInt(i + 1)));
    const db = openDb(":memory:");
    await discoverMarkets({ db, client: client(f), getLogs: f.getLogs });
    expect(knownMarkets(db)).toHaveLength(10);
  });

  it("reads sizes and marks a market live when it has borrowers", async () => {
    const f = new FakeMorpho();
    f.createMarket(300n, params(NVDA));
    const db = openDb(":memory:");
    await discoverMarkets({ db, client: client(f), getLogs: f.getLogs });
    const [s] = await readStates({ client: client(f), morpho: MORPHO.blue as `0x${string}` }, knownMarkets(db));
    expect(s!.live).toBe(true);
    expect(s!.utilization).toBe(6n * 10n ** 17n);
  });
});

describe("node limits", () => {
  it("waits out a rate limit instead of splitting the range", async () => {
    const { getLogsSplit } = await import("../src/chain/client.js");
    let calls = 0;
    const spans: bigint[] = [];
    const out = await getLogsSplit(async (a, b) => {
      calls++;
      spans.push(b - a);
      if (calls < 3) throw new Error("Too Many Requests");
      return [1, 2, 3];
    }, 0n, 99_999n, 0, 1);
    expect(out).toEqual([1, 2, 3]);
    expect(new Set(spans).size).toBe(1); // the same range every time
  });

  it("splits on the node's result cap and span refusals", async () => {
    const { getLogsSplit, isRangeRefusal, isRateLimit } = await import("../src/chain/client.js");
    expect(isRangeRefusal(new Error("logs matched by query exceeds limit of 10000"))).toBe(true);
    expect(isRangeRefusal(new Error("query spans 137000001 blocks, narrow the block range"))).toBe(true);
    expect(isRangeRefusal(new Error("log query timed out"))).toBe(true);
    expect(isRangeRefusal(new Error("Too Many Requests"))).toBe(false);
    expect(isRateLimit(new Error("HTTP request failed. Status: 429"))).toBe(true);
    const got = await getLogsSplit(async (a, b) => {
      if (b - a > 10n) throw new Error("exceeds limit of 10000");
      return [a];
    }, 0n, 40n);
    expect(got.length).toBeGreaterThan(3);
  });
});
