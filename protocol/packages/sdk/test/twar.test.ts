import { describe, expect, it } from "vitest";
import { timeAveragedRate, DEFAULT_WINDOW } from "../src/twar.js";
import { WAD, YEAR } from "../src/morpho.js";

// an index growing at exactly 5% a year, simple
const at = (t: bigint) => WAD + (WAD * 5n * t) / (100n * YEAR);

describe("time-averaged rate", () => {
  it("picks the newest observation at least a window old", () => {
    const obs = Array.from({ length: 100 }, (_, i) => ({ t: BigInt(i) * 600n, index: at(BigInt(i) * 600n) }));
    const now = 99n * 600n + 300n;
    const r = timeAveragedRate(obs, now, at(now));
    expect(r.span).toBeGreaterThanOrEqual(DEFAULT_WINDOW);
    expect(r.span).toBeLessThan(DEFAULT_WINDOW + 600n);
    expect(r.ready).toBe(true);
    expect(Number(r.apr) / 1e18).toBeCloseTo(0.05, 3);
  });

  it("falls back to the oldest observation and says when it is not ready", () => {
    const obs = [{ t: 1000n, index: at(1000n) }];
    const r = timeAveragedRate(obs, 1000n + 3600n, at(1000n + 3600n));
    expect(r.span).toBe(3600n);
    expect(r.ready).toBe(false);
    expect(timeAveragedRate([], 5n, 5n).ready).toBe(false);
  });

  it("is zero when the index fell", () => {
    expect(timeAveragedRate([{ t: 0n, index: 10n ** 18n }], DEFAULT_WINDOW, 10n ** 18n - 1n).apr).toBe(0n);
  });
});
