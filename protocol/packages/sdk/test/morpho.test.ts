import { describe, expect, it } from "vitest";
import { accrue, borrowIndex, supplyIndex, marketId, realizedRate, supplyRate, utilization, wTaylorCompounded, debtOf, depositOf, WAD, YEAR, type MarketState } from "../src/morpho.js";
import { USDG } from "../src/addresses.js";

const m0: MarketState = { totalSupplyAssets: 1_000_000_000_000n, totalSupplyShares: 1_000_000_000_000n * 10n ** 6n, totalBorrowAssets: 900_000_000_000n, totalBorrowShares: 900_000_000_000n * 10n ** 6n, lastUpdate: 1000n, fee: 0n };
const rate5 = (5n * WAD) / 100n / YEAR; // 5% a year, per second

describe("Morpho math", () => {
  it("computes a market id as keccak of its parameters", () => {
    // the USDe market on Robinhood Chain (checked against Morpho's own idToMarketParams in the fork test)
    const id = marketId({ loanToken: USDG, collateralToken: "0x5d3a1ff2b6bab83b63cd9ad0787074081a52ef34", oracle: "0x0000000000000000000000000000000000000000", irm: "0x2bd3d5965b26b51814ac95127b2b80dd6ccc0fa1", lltv: 915000000000000000n });
    expect(id).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("compounds like Morpho: three Taylor terms", () => {
    const x = wTaylorCompounded(rate5, YEAR);
    // e^0.05 - 1 = 0.051271096; the third-order series gives 0.051270833
    expect(Number(x) / 1e18).toBeCloseTo(0.0512708, 6);
  });

  it("starts both indices near 1e18 and grows the borrow index by the interest", () => {
    expect(borrowIndex(m0)).toBe(10n ** 18n);
    const m1 = accrue(m0, rate5, m0.lastUpdate + YEAR);
    const r = realizedRate(borrowIndex(m0), borrowIndex(m1), YEAR);
    expect(Number(r) / 1e18).toBeCloseTo(0.05127, 4);
    // lenders earn utilization times that (no fee)
    const s = realizedRate(supplyIndex(m0), supplyIndex(m1), YEAR);
    expect(Number(s) / 1e18).toBeCloseTo(0.05127 * 0.9, 4);
  });

  it("takes Morpho's fee out of the supply side as shares", () => {
    const fee = (WAD * 10n) / 100n;
    const m1 = accrue({ ...m0, fee }, rate5, m0.lastUpdate + YEAR);
    const s = realizedRate(supplyIndex(m0), supplyIndex(m1), YEAR);
    expect(Number(s) / 1e18).toBeCloseTo(0.05127 * 0.9 * 0.9, 4);
    expect(supplyRate(rate5, { ...m0, fee })).toBe(((((rate5 * utilization(m0)) / WAD) * (WAD - fee)) / WAD));
  });

  it("accrues nothing with no time or no borrowers", () => {
    expect(accrue(m0, rate5, m0.lastUpdate)).toEqual(m0);
    const empty = { ...m0, totalBorrowAssets: 0n, totalBorrowShares: 0n };
    expect(accrue(empty, rate5, m0.lastUpdate + 100n).totalSupplyAssets).toBe(empty.totalSupplyAssets);
  });

  it("reads a loan up and a deposit down, as Morpho does", () => {
    const shares = 123_456_789n;
    expect(debtOf(shares, m0) * 10n ** 6n).toBeGreaterThanOrEqual(shares);
    expect(depositOf(shares, m0) * 10n ** 6n).toBeLessThanOrEqual(shares);
  });

  it("gives no realized rate when the index fell or no time passed", () => {
    expect(realizedRate(10n, 9n, 100n)).toBe(0n);
    expect(realizedRate(10n, 11n, 0n)).toBe(0n);
  });
});
