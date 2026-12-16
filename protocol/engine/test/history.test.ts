import { describe, expect, it } from "vitest";
import { WAD, YEAR, borrowIndex } from "imperion-sdk";
import { openDb } from "../src/db.js";
import { RateHistory, historyOf, indexAt } from "../src/morpho/history.js";
import { FakeMorpho, Sim, WHO, params, tsOf } from "./fake-morpho.js";

const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec";
function setup() {
  const f = new FakeMorpho();
  const id = f.createMarket(300n, params(NVDA));
  const other = f.createMarket(301n, params(NVDA, 1n, "0x00000000000000000000000000000000000000bb")); // not USDG
  const sim = new Sim(f, id, 300n);
  let b = 400n;
  sim.supply(b, 1_000_000_000_000n);
  sim.borrow((b += 50_000n), 800_000_000_000n);
  sim.setFee((b += 3_000_000n), WAD / 10n);
  f.push(b + 1n, "Supply", { id: other, caller: WHO, onBehalf: WHO, assets: 5n, shares: 5n });
  for (let i = 0; i < 40; i++) {
    b += 700_000n + BigInt(i) * 13_337n;
    if (i % 3 === 0) sim.supply(b, 10_000_000n * BigInt(i + 1));
    else if (i % 3 === 1) sim.borrow(b, 7_000_000n * BigInt(i + 1));
    else sim.repay(b, sim.s.totalBorrowShares / 50n);
    if (i === 20) sim.rate = (12n * WAD) / 100n / YEAR;
  }
  sim.badDebt((b += 100n), 1_000_000n, sim.s.totalBorrowShares / 1000n);
  // the accrual of the liquidation's block came before the bad debt was written off
  f.head = b + 1000n;
  const client = { getBlockNumber: async () => f.head, getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ number: blockNumber, timestamp: tsOf(blockNumber) }) };
  return { f, id, sim, client };
}

describe("rate history", () => {
  it("replays every USDG market's totals exactly from Morpho's events", async () => {
    const { f, id, sim, client } = setup();
    const db = openDb(":memory:");
    const h = new RateHistory({ db, client: client as never, getLogs: f.getLogs, firstBlock: 286n, confirmations: 0n });
    await h.step();
    const r = h.replayed(id)!;
    expect(r.totalSupplyAssets).toBe(sim.s.totalSupplyAssets);
    expect(r.totalSupplyShares).toBe(sim.s.totalSupplyShares);
    expect(r.totalBorrowAssets).toBe(sim.s.totalBorrowAssets);
    expect(r.totalBorrowShares).toBe(sim.s.totalBorrowShares);
    expect(r.fee).toBe(WAD / 10n);
    expect(h.cursor()).toBe(f.head);
    expect((db.prepare("SELECT COUNT(*) AS n FROM market_state").get() as { n: number }).n).toBe(1); // the lookalike is ignored
  });

  it("records the rate and both indices at every accrual, with times between exactly read blocks", async () => {
    const { f, id, client } = setup();
    const db = openDb(":memory:");
    const h = new RateHistory({ db, client: client as never, getLogs: f.getLogs, firstBlock: 286n, confirmations: 0n });
    await h.step();
    const rows = db.prepare("SELECT * FROM accruals WHERE market = ? ORDER BY block").all(id.toLowerCase()) as { ts: number; block: number; rate: string; borrow_index: string }[];
    expect(rows.length).toBeGreaterThan(40);
    for (const r of rows) expect(Math.abs(r.ts - Number(tsOf(BigInt(r.block))))).toBeLessThanOrEqual(1); // linear chain time
    expect(rows.at(-1)!.rate).toBe(((12n * WAD) / 100n / YEAR).toString());
    const r = h.replayed(id)!;
    expect(BigInt(rows.at(-1)!.borrow_index)).toBeGreaterThan(borrowIndex(r) - borrowIndex(r) / 1000n);
    expect(BigInt(rows.at(-1)!.borrow_index)).toBeGreaterThan(BigInt(rows[0]!.borrow_index));
    const hist = historyOf(db, id, { bucket: "day" });
    expect(hist.length).toBeGreaterThan(5);
    const mid = indexAt(db, id, rows[10]!.ts)!;
    expect(mid.borrowIndex).toBe(BigInt(rows[10]!.borrow_index));
    expect(indexAt(db, id, 0)).toBeNull();
  });

  it("resumes from its cursor and gives the same result in small steps as in one", async () => {
    const { f, id, client } = setup();
    const a = openDb(":memory:");
    const b = openDb(":memory:");
    const one = new RateHistory({ db: a, client: client as never, getLogs: f.getLogs, firstBlock: 286n, confirmations: 0n });
    await one.step();
    const many = new RateHistory({ db: b, client: client as never, getLogs: f.getLogs, firstBlock: 286n, confirmations: 0n, maxRange: 300_000n });
    while (many.cursor() < f.head) await many.step(3);
    expect(many.replayed(id)).toEqual(one.replayed(id));
  });

  it("halves a range the node refuses and still applies every event once", async () => {
    const { f, id, sim, client } = setup();
    f.maxResults = 4;
    const db = openDb(":memory:");
    const h = new RateHistory({ db, client: client as never, getLogs: f.getLogs, firstBlock: 286n, confirmations: 0n });
    await h.step();
    expect(h.replayed(id)!.totalBorrowShares).toBe(sim.s.totalBorrowShares);
  });

  it("reads each block time exactly when following the head", async () => {
    const { f, id, sim, client } = setup();
    const db = openDb(":memory:");
    const h = new RateHistory({ db, client: client as never, getLogs: f.getLogs, firstBlock: 286n, confirmations: 0n });
    await h.step();
    sim.borrow(f.head + 5n, 1_000_000n);
    f.head += 10n;
    await h.step();
    const last = db.prepare("SELECT ts_exact FROM accruals WHERE market = ? ORDER BY block DESC LIMIT 1").get(id.toLowerCase()) as { ts_exact: number };
    expect(last.ts_exact).toBe(1);
    expect(h.replayed(id)!.totalBorrowAssets).toBe(sim.s.totalBorrowAssets);
  });
});
