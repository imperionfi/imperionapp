import { describe, expect, it } from "vitest";
import { cdf, expNeg, capRate, capPrice, capPayout, averageSpread, sqrt, CAP_BAND } from "../src/caps.js";
import { WAD } from "../src/morpho.js";

const f = (x: bigint) => Number(x) / 1e18;

describe("cap pricing", () => {
  it("has a normal distribution good to 1e-7", () => {
    expect(f(cdf(0n))).toBeCloseTo(0.5, 7);
    expect(f(cdf(WAD))).toBeCloseTo(0.8413447, 6);
    expect(f(cdf(-2n * WAD))).toBeCloseTo(0.0227501, 6);
    expect(f(expNeg(WAD))).toBeCloseTo(Math.exp(-1), 12);
    expect(sqrt(10n ** 36n)).toBe(10n ** 18n);
  });

  it("prices an at-the-money cap near s / sqrt(2 pi)", () => {
    const term = 30n * 86_400n;
    const s = averageSpread(10n ** 17n, term);
    const r = capRate(5n * 10n ** 16n, 5n * 10n ** 16n, 10n ** 17n, term);
    expect(f(r)).toBeCloseTo((f(s) * 0.3989423), 6);
  });

  it("is worth more the lower the strike, and never more than the band", () => {
    const term = 90n * 86_400n;
    const a = capRate(5n * 10n ** 16n, 4n * 10n ** 16n, 2n * 10n ** 17n, term);
    const b = capRate(5n * 10n ** 16n, 6n * 10n ** 16n, 2n * 10n ** 17n, term);
    const deep = capRate(5n * 10n ** 16n, 0n, 2n * 10n ** 17n, term);
    expect(a).toBeGreaterThan(b);
    expect(deep).toBeLessThanOrEqual(CAP_BAND);
    expect(capRate(5n * 10n ** 16n, 10n ** 18n, 10n ** 17n, term)).toBe(0n);
  });

  it("charges the premium for the term and sets aside the band", () => {
    const p = capPrice(1_000_000_000_000n, 5n * 10n ** 16n, 6n * 10n ** 16n, 10n ** 17n, 30n * 86_400n);
    expect(p.maxPayout).toBe(20_547_945_206n);
    expect(p.premium).toBeGreaterThan(0n);
    expect(p.premium).toBeLessThan(p.maxPayout);
  });

  it("pays the interest above the strike, at most the band", () => {
    const year = 365n * 86_400n;
    // the index grew 10% in a year against a 6% strike: 4% of the notional
    expect(capPayout(1_000_000n, 6n * 10n ** 16n, WAD, (WAD * 110n) / 100n, year, 10n ** 9n)).toBe(40_000n);
    expect(capPayout(1_000_000n, 6n * 10n ** 16n, WAD, (WAD * 104n) / 100n, year, 10n ** 9n)).toBe(0n);
    expect(capPayout(1_000_000n, 0n, WAD, WAD * 2n, year, 10n ** 9n)).toBe(250_000n);
  });
});
