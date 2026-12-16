import { describe, expect, it } from "vitest";
import { USDG, borrowIndex } from "imperion-sdk";
import { openDb } from "../src/db.js";
import { indexAt } from "../src/morpho/history.js";
import { SampledHistory } from "../src/morpho/sampled.js";

const A = "0x" + "a1".repeat(32);
const B = "0x" + "b2".repeat(32);
const COLL = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec";
const T0 = 1_790_000_000;
const HEAD = 20_000_000n; // ten blocks a second
const at = (b: bigint) => T0 + Number(b / 10n);
// the market updates every hour; its debt grows by a fixed amount each time
const state = (b: bigint) => {
  const n = BigInt(Math.floor((at(b) - T0) / 3600));
  return [2_000_000_000n + n * 1_000n, 2_000_000_000_000_000n, 1_000_000_000n + n * 1_000n, 1_000_000_000_000_000n, BigInt(T0) + n * 3600n, 0n];
};
function fake(failAfter = Infinity) {
  let reads = 0;
  return {
    get reads() { return reads; },
    getBlock: async (o: { blockNumber?: bigint }) => ({ number: o.blockNumber ?? HEAD, timestamp: BigInt(at(o.blockNumber ?? HEAD)) }),
    multicall: async (o: { blockNumber?: bigint; contracts: { functionName: string; args?: string[] }[]; allowFailure: boolean }) =>
      o.contracts.map((c) => {
        if (c.functionName === "idToMarketParams") return [c.args![0] === A ? USDG : COLL, COLL, COLL, COLL, 1n];
        if (c.functionName === "market") {
          if (++reads > failAfter) throw new Error("node down");
          return state(o.blockNumber!);
        }
        return { status: "success", result: c.functionName === "decimals" ? 18 : "TEST" };
      }),
  };
}

describe("sampled history", () => {
  it("keeps only markets that lend the real USDG", async () => {
    const db = openDb(":memory:");
    await new SampledHistory({ db, client: fake() as never, markets: [A, B] }).seed();
    expect((db.prepare("SELECT id FROM markets").all() as { id: string }[]).map((r) => r.id)).toEqual([A]);
  });

  it("stores exact index points at the market's own update times", async () => {
    const db = openDb(":memory:");
    const h = new SampledHistory({ db, client: fake() as never, markets: [A] });
    await h.seed();
    await h.backfill();
    const rows = db.prepare("SELECT ts, borrow_index FROM accruals ORDER BY ts").all() as { ts: number; borrow_index: string }[];
    expect(rows.length).toBeGreaterThan(100);
    for (const r of rows) {
      expect((r.ts - T0) % 3600).toBe(0);
      const s = state(BigInt(r.ts - T0) * 10n);
      expect(r.borrow_index).toBe(borrowIndex({ totalSupplyAssets: s[0]!, totalSupplyShares: s[1]!, totalBorrowAssets: s[2]!, totalBorrowShares: s[3]!, lastUpdate: s[4]!, fee: 0n }).toString());
    }
    expect(at(HEAD) - indexAt(db, A, at(HEAD))!.ts).toBeLessThanOrEqual(2 * 3600);
  });

  it("finishes the past after a restart without reading it twice", async () => {
    const db = openDb(":memory:");
    const broken = new SampledHistory({ db, client: fake(60) as never, markets: [A] });
    await broken.seed();
    await expect(broken.backfill()).rejects.toThrow("node down");
    const client = fake();
    await new SampledHistory({ db, client: client as never, markets: [A] }).backfill();
    const whole = fake();
    const fresh = openDb(":memory:");
    const f = new SampledHistory({ db: fresh, client: whole as never, markets: [A] });
    await f.seed();
    await f.backfill();
    expect(client.reads).toBe(whole.reads - 60);
    const n = (d: typeof db) => (d.prepare("SELECT COUNT(*) AS n FROM accruals").get() as { n: number }).n;
    expect(n(db)).toBe(n(fresh));
  });
});
