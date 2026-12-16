import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { WAD, YEAR, borrowIndex } from "imperion-sdk";
import { openDb } from "../src/db.js";
import { loadConfig } from "../src/config.js";
import { Engine } from "../src/engine.js";
import { FakeMorpho, Sim, params, tsOf } from "./fake-morpho.js";

const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec";

/** A chain with one live USDG market driven by Sim and one empty USDG market. */
function chain() {
  const f = new FakeMorpho();
  const id = f.createMarket(300n, params(NVDA));
  const empty = f.createMarket(310n, params(NVDA, 770000000000000000n));
  const sim = new Sim(f, id, 300n);
  let b = 400n;
  sim.supply(b, 5_000_000_000_000n);
  sim.borrow((b += 10n), 4_000_000_000_000n);
  for (let i = 0; i < 30; i++) sim.borrow((b += 200_000n), 1_000_000n);
  f.head = b + 200_000n;
  const now = () => tsOf(f.head);
  const client = {
    getBlockNumber: async () => f.head,
    getBlock: async (a: { blockNumber?: bigint }) => ({ number: a.blockNumber ?? f.head, timestamp: tsOf(a.blockNumber ?? f.head) }),
    request: async () => [],
    multicall: async ({ contracts, allowFailure }: { contracts: { address: string; functionName: string; args?: unknown[] }[]; allowFailure: boolean }) =>
      contracts.map((c) => {
        let v: unknown;
        if (c.functionName === "market") {
          const s = c.args![0] === id ? sim.s : { totalSupplyAssets: 0n, totalSupplyShares: 0n, totalBorrowAssets: 0n, totalBorrowShares: 0n, lastUpdate: 1n, fee: 0n };
          v = [s.totalSupplyAssets, s.totalSupplyShares, s.totalBorrowAssets, s.totalBorrowShares, s.lastUpdate, s.fee];
        } else if (c.functionName === "borrowRateView") v = sim.rate;
        else if (c.functionName === "position") v = [0n, c.args![1] === "0x00000000000000000000000000000000000000ee" ? sim.s.totalBorrowShares : 0n, 0n];
        else if (c.functionName === "symbol") v = "NVDA";
        else if (c.functionName === "name") v = "NVIDIA";
        else if (c.functionName === "decimals") v = 18;
        return allowFailure ? { status: "success", result: v } : v;
      }),
  };
  return { f, id, empty, sim, client, now };
}

let engine: Engine | null = null;
afterEach(async () => {
  await engine?.stop();
  engine = null;
});

async function boot() {
  const c = chain();
  const cfg = { ...loadConfig({}), port: 0, host: "127.0.0.1", historyMinSupply: 1n };
  engine = new Engine({ cfg, client: c.client as never, db: openDb(":memory:"), getLogs: c.f.getLogs });
  engine.history.d.confirmations = 0n;
  await engine.discoverOnce();
  while (engine.history.cursor() < c.f.head) await engine.historyOnce();
  await engine.boardOnce();
  await engine.start({ api: true });
  const port = (engine.server!.address() as AddressInfo).port;
  const get = async (p: string, headers: Record<string, string> = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { headers });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { ...c, get };
}

describe("engine API: the live rate board", () => {
  it("lists live USDG markets, and every one with all=1", async () => {
    const { get, id } = await boot();
    const live = await get("/api/markets");
    expect(live.status).toBe(200);
    expect(live.body.count).toBe(2);
    expect(live.body.live).toBe(1);
    expect(live.body.markets.map((m: { id: string }) => m.id)).toEqual([id.toLowerCase()]);
    expect(live.body.markets[0].collateral.symbol).toBe("NVDA");
    const all = await get("/api/markets?all=1");
    expect(all.body.markets).toHaveLength(2);
  });

  it("serves the board: spot, time-averaged and realized rates from the chain and the history", async () => {
    const { get, id, sim } = await boot();
    const b = await get("/api/board");
    const row = b.body.rows[0];
    expect(row.id).toBe(id.toLowerCase());
    expect(row.borrowApr).toBe((sim.rate * YEAR).toString());
    expect(Number(row.avgBorrowApr) / 1e18).toBeCloseTo(0.05, 3);
    expect(row.avgReady).toBe(true);
    expect(Number(row.utilization) / 1e18).toBeCloseTo(0.8, 2);
    expect(Number(row.realized.day) / 1e18).toBeCloseTo(0.05, 3);
    expect(BigInt(row.borrowIndex)).toBeGreaterThan(borrowIndex(sim.s) - 1n);
  });

  it("answers one market with its rate and its history in hourly or daily points", async () => {
    const { get, id } = await boot();
    const one = await get(`/api/markets/${id}`);
    expect(one.body.rate.id).toBe(id.toLowerCase());
    expect(one.body.history.accruals).toBeGreaterThan(30);
    const days = await get(`/api/markets/${id}/history?bucket=day`);
    const hours = await get(`/api/markets/${id}/history?bucket=hour`);
    expect(hours.body.points.length).toBeGreaterThan(days.body.points.length);
    expect((await get(`/api/markets/${id}/history?bucket=week`)).status).toBe(400);
    expect((await get(`/api/markets/0x${"ab".repeat(32)}`)).status).toBe(404);
    expect((await get("/api/nothing")).status).toBe(404);
  });

  it("reports its health and limits each visitor's requests", async () => {
    const { get } = await boot();
    const h = await get("/api/health");
    expect(h.body.history.caughtUp).toBe(true);
    expect(h.body.markets.tracked).toBe(1);
    let last = 200;
    for (let i = 0; i < 605 && last === 200; i++) last = (await get("/healthz", { "x-forwarded-for": "9.9.9.9" })).status;
    expect(last).toBe(429);
    expect((await get("/healthz")).status).toBe(200); // the site's own server rendering is not counted
  });
});

describe("engine API: lock your rate", () => {
  it("reads a wallet's loans on the board's markets", async () => {
    const { get, id } = await boot();
    const r = await get("/api/wallet/0x00000000000000000000000000000000000000ee/loans");
    expect(r.status).toBe(200);
    expect(r.body.loans).toHaveLength(1);
    expect(r.body.loans[0].market).toBe(id.toLowerCase());
    expect(BigInt(r.body.loans[0].debt)).toBeGreaterThan(4_000_000_000_000n);
    expect((await get("/api/wallet/0x12/loans")).status).toBe(404);
  });

  it("quotes a lock with real Morpho figures and says why the locked rate is not available before deployment", async () => {
    const { get, id } = await boot();
    const r = await get(`/api/quote/lock?market=${id}&term=30&wallet=0x00000000000000000000000000000000000000ee`);
    expect(r.status).toBe(200);
    expect(r.body.available).toBe(false);
    expect(r.body.reason).toMatch(/not deployed/);
    expect(r.body.notional).toBe(r.body.debt);
    expect(BigInt(r.body.costAtToday)).toBeGreaterThan(0n);
    expect(BigInt(r.body.initialMargin)).toBeGreaterThan(0n);
    expect((await get(`/api/quote/lock?market=${id}&term=45&notional=1`)).status).toBe(400);
    expect((await get(`/api/quote/lock?market=${id}&term=365&notional=1`)).status).toBe(400);
    const long = await get(`/api/quote/lock?market=${id}&term=180&notional=100000000000`);
    expect(long.status).toBe(200);
    expect(long.body.term).toBe(180 * 86_400);
    // 10% a year over 180 days plus 0.2% on 100,000 USDG, as the contract computes it
    expect(long.body.initialMargin).toBe("5131506850");
    expect((await get(`/api/quote/lock?market=${id}`)).status).toBe(400);
    expect((await get(`/api/quote/lock?market=0x${"ab".repeat(32)}&notional=5`)).status).toBe(404);
  });
});

describe("engine API: rate caps", () => {
  it("quotes a cap: the model before deployment, clearly labelled, and what it pays at a few average rates", async () => {
    const { get, id } = await boot();
    const r = await get(`/api/quote/cap?market=${id}&term=30&notional=1000000000000&strike=60000000000000000`);
    expect(r.status).toBe(200);
    expect(r.body.available).toBe(false);
    expect(r.body.model.note).toMatch(/not a price/);
    expect(BigInt(r.body.model.premium)).toBeGreaterThan(0n);
    expect(r.body.maxPayout).toBeUndefined();
    const s = r.body.scenarios;
    expect(s).toHaveLength(4);
    expect(s[1].payout).toBe("0"); // at the strike, nothing
    // 25 points above the strike for 30 days on 1,000,000: 20,547.94
    expect(s[3].payout).toBe("20547945205");
    expect((await get(`/api/quote/cap?market=${id}&notional=1`)).status).toBe(400);
  });
});

describe("engine API: earn a fixed rate", () => {
  it("quotes the amount at the end, as a labelled model before deployment", async () => {
    const { get, id } = await boot();
    const r = await get(`/api/quote/earn?market=${id}&term=90&amount=100000000000`);
    expect(r.status).toBe(200);
    expect(r.body.available).toBe(false);
    expect(BigInt(r.body.model.atEnd)).toBeGreaterThan(100_000_000_000n);
    expect(r.body.model.note).toMatch(/not a rate/);
    expect((await get(`/api/quote/earn?market=${id}`)).status).toBe(400);
    const long = await get(`/api/quote/earn?market=${id}&term=180&amount=100000000000`);
    expect(long.body.term).toBe(180 * 86_400);
    expect(BigInt(long.body.model.atEnd)).toBeGreaterThan(BigInt(r.body.model.atEnd));
  });
});

describe("engine API: the curve, the lookback and positions", () => {
  it("computes what locking days ago would have saved, from the real history", async () => {
    const { get, id } = await boot();
    const r = await get(`/api/lookback?market=${id}&days=3&notional=1000000000000`);
    expect(r.status).toBe(200);
    expect(r.body.available).toBe(true);
    expect(r.body.lockRateSource).toBe("time-averaged rate");
    // a steady 5% market: the lock at the average then costs what floating cost
    expect(Number(r.body.realizedApr) / 1e18).toBeCloseTo(0.05, 3);
    const f = Number(r.body.floatingCost);
    expect(Math.abs(Number(r.body.saved))).toBeLessThan(f * 0.01);
    expect(r.body.path.length).toBeGreaterThan(0);
    // longer than the history: it covers what there is and says so plainly
    const far = await get(`/api/lookback?market=${id}&days=300`);
    expect(far.body.available).toBe(true);
    expect(far.body.partial).toBe(true);
    expect(far.body.coveredDays).toBeGreaterThan(0);
    expect(far.body.coveredDays).toBeLessThan(300);
    expect(far.body.note).toMatch(new RegExp(`covers ${far.body.coveredDays} days, not 300\\.$`));
    expect(r.body.partial).toBe(false);
    expect(r.body.coveredDays).toBe(3);
    expect(r.body.note).toBeUndefined();
    expect((await get(`/api/lookback?market=${id}&days=0`)).status).toBe(400);
  });

  it("answers the curve and positions before deployment without inventing anything", async () => {
    const { get, id } = await boot();
    const c = await get(`/api/curve?market=${id}`);
    expect(c.body.deployed).toBe(false);
    expect(c.body.terms.map((t: { days: number }) => t.days)).toEqual([7, 30, 90, 180]);
    expect(c.body.terms[0].borrow).toBeNull();
    expect(c.body.average.borrow).toBeDefined();
    expect((await get("/api/pools")).body).toEqual({ deployed: false, pools: [] });
    expect((await get("/api/positions/1")).status).toBe(404);
    const w = await get("/api/wallet/0x00000000000000000000000000000000000000ee/positions");
    expect(w.body.positions).toEqual([]);
    expect((await get("/api/vaults")).body).toEqual({ deployed: false, vaults: [] });
    expect((await get("/api/vaults/0x00000000000000000000000000000000000000ee")).status).toBe(404);
    expect((await get("/api/burns")).body).toEqual({ deployed: false, token: null, burns: [] });
    expect((await get("/api/contracts")).body.deployed).toBe(false);
    const k = await get("/api/keepers");
    expect(k.body.keepers).toEqual([]);
  });
});
