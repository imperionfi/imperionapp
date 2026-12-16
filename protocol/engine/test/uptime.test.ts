import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { recordChecks, uptime } from "../src/uptime.js";

const T0 = 1_800_000_000;
const healthy = { ok: true, keepers: [{ name: "burn", on: true, lastError: null }, { name: "vaults", on: false, lastError: null }], sources: [{ name: "rate board", ok: true }] };

describe("uptime", () => {
  it("is empty before the first check", () => {
    const u = uptime(openDb(":memory:"), T0);
    expect(u.since).toBeNull();
    expect(u.rows).toEqual([]);
  });

  it("records the engine, keepers that are on, and sources, and adds them up per slot", () => {
    const db = openDb(":memory:");
    for (let i = 0; i < 60; i++) recordChecks(db, { ...healthy, sources: [{ name: "rate board", ok: i < 50 }] }, T0 + i * 60);
    const now = T0 + 59 * 60;
    const u = uptime(db, now, 1, 4);
    expect(u.since).toBe(T0);
    expect(u.rows.map((r) => `${r.kind}:${r.name}`)).toEqual(["engine:engine", "source:rate board", "keeper:burn"]);
    const eng = u.rows[0]!;
    expect(eng.uptime).toBe(1);
    expect(eng.checks).toBe(60);
    expect(eng.slots.every((s) => s === 1)).toBe(true);
    const feed = u.rows[1]!;
    expect(feed.uptime).toBeCloseTo(50 / 60);
    expect(feed.slots[3]).toBeCloseTo(5 / 15);
    expect(feed.incidents).toEqual([{ from: T0 + 50 * 60, to: T0 + 59 * 60, checks: 10 }]);
  });

  it("counts minutes with no check at all against the engine only", () => {
    const db = openDb(":memory:");
    // 30 minutes of checks, then the engine is gone for 30 minutes
    for (let i = 0; i < 30; i++) recordChecks(db, healthy, T0 + i * 60);
    const now = T0 + 60 * 60 - 1;
    const u = uptime(db, now, 1, 4);
    const eng = u.rows.find((r) => r.kind === "engine")!;
    expect(eng.uptime).toBeCloseTo(0.5, 1);
    expect(eng.slots[3]).toBe(0);
    const burn = u.rows.find((r) => r.name === "burn")!;
    expect(burn.uptime).toBe(1);
    expect(burn.slots[3]).toBeNull();
  });

  it("marks a keeper whose last run failed", () => {
    const db = openDb(":memory:");
    recordChecks(db, { ...healthy, keepers: [{ name: "burn", on: true, lastError: "rpc down" }] }, T0);
    const burn = uptime(db, T0).rows.find((r) => r.name === "burn")!;
    expect(burn.uptime).toBe(0);
    expect(burn.incidents).toHaveLength(1);
  });

  it("keeps a week of checks", () => {
    const db = openDb(":memory:");
    recordChecks(db, { ...healthy, keepers: [{ name: "burn", on: true, lastError: "rpc down" }] }, T0);
    recordChecks(db, healthy, T0 + 8 * 86400);
    const n = (db.prepare("SELECT COUNT(*) AS n FROM checks").get() as { n: number }).n;
    expect(n).toBe(3);
    const u = uptime(db, T0 + 8 * 86400);
    expect(u.since).toBe(T0 + 8 * 86400);
    expect(u.rows.find((r) => r.name === "burn")!.uptime).toBe(1);
  });
});
