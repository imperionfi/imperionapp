import { describe, expect, it } from "vitest";
import { encodeAbiParameters, keccak256 } from "viem";
import { poolId, initialMargin, maintenanceMargin, feeFor, interestFor, termDays, DAY, TERMS, TERM_DAYS } from "../src/terms.js";
import { readLoans } from "../src/loans.js";
import { WAD, YEAR } from "../src/morpho.js";

const M = ("0x" + "c8".repeat(32)) as `0x${string}`;

describe("terms and margin", () => {
  it("computes pool ids like RatePools", () => {
    expect(poolId(M, "borrow", 30n * DAY)).toBe(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint8" }, { type: "uint32" }], [M, 0, 2592000])));
    expect(poolId(M, 1, 7n * DAY)).not.toBe(poolId(M, 0, 7n * DAY));
    expect(TERMS.map(Number)).toEqual([604800, 2592000, 7776000, 15552000]);
    expect([...TERM_DAYS]).toEqual([7, 30, 90, 180]);
    expect(poolId(M, "borrow", 180n * DAY)).toBe(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint8" }, { type: "uint32" }], [M, 0, 15552000])));
  });

  it("checks a term: 7, 30, 90 or 180 days, in days or seconds", () => {
    expect(termDays(180)).toBe(180);
    expect(termDays(15_552_000n)).toBe(180);
    expect(termDays(7n * DAY)).toBe(7);
    for (const bad of [0, 1, 45, 365, 31_536_000, 181]) expect(() => termDays(bad)).toThrow(RangeError);
  });

  it("matches the contract's margin and fee at 180 days", () => {
    // checked against ImperionSwaps.initialMargin(100,000 USDG, 180 days) and maintenance in Term180.t.sol
    expect(initialMargin(100_000_000_000n, 180n * DAY)).toBe(5_131_506_850n);
    expect(maintenanceMargin(100_000_000_000n, 180n * DAY)).toBe(3_058_904_110n);
    expect(maintenanceMargin(100_000_000_000n, 90n * DAY)).toBe(1_579_452_055n);
    expect(feeFor(100_000_000_000n, 2n * 10n ** 15n, 180n * DAY)).toBe(98_630_137n);
  });

  it("matches the contract's margin arithmetic", () => {
    // checked against ImperionSwaps.initialMargin(100,000 USDG, 30 days) in the contract tests
    expect(initialMargin(100_000_000_000n, 30n * DAY)).toBe(1_021_917_809n);
    expect(maintenanceMargin(100_000_000_000n, 0n)).toBe(100_000_000n);
    expect(feeFor(100_000_000_000n, 2n * 10n ** 15n, 30n * DAY)).toBe(16_438_357n);
    expect(interestFor(1_000_000_000_000n, (5n * WAD) / 100n, YEAR)).toBe(50_000_000_000n);
  });
});

describe("readLoans", () => {
  it("reads only markets with debt and accrues them to the block", async () => {
    const params = { loanToken: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", collateralToken: "0x0000000000000000000000000000000000000001", oracle: "0x0000000000000000000000000000000000000002", irm: "0x0000000000000000000000000000000000000003", lltv: 1n } as const;
    const rate = (5n * WAD) / 100n / YEAR;
    const client = {
      getBlock: async () => ({ number: 10n, timestamp: 1_000n + 365n * 86_400n }),
      multicall: async ({ contracts }: { contracts: { functionName: string; args: unknown[] }[] }) =>
        contracts.map((c) => {
          if (c.functionName === "position") return c.args[0] === M ? [0n, 1_000_000n * 10n ** 6n * 10n ** 6n, 7n] : [0n, 0n, 0n];
          if (c.functionName === "market") return [2_000_000n * 10n ** 6n, 2n * 10n ** 18n, 1_000_000n * 10n ** 6n, 10n ** 18n, 1_000n, 0n];
          return { status: "success", result: rate };
        }),
    };
    const loans = await readLoans(client as never, "0x00000000000000000000000000000000000000aa", [{ id: M, params: params as never }, { id: ("0x" + "11".repeat(32)) as `0x${string}`, params: params as never }]);
    expect(loans).toHaveLength(1);
    expect(loans[0]!.collateral).toBe(7n);
    // a year at 5%, compounded to the third term: about 1,051,271 USDG
    expect(Number(loans[0]!.debt) / 1e6).toBeCloseTo(1_051_270.8, 0);
    expect(loans[0]!.borrowApr).toBe(rate * YEAR);
  });
});
