import { describe, expect, it } from "vitest";
import { readRate } from "../src/rates.js";
import { accrue, borrowIndex, WAD, YEAR, type MarketState } from "../src/morpho.js";

const P = ["0x5fc5360d0400a0fd4f2af552add042d716f1d168", "0x0000000000000000000000000000000000000001", "0x0000000000000000000000000000000000000002", "0x0000000000000000000000000000000000000003", 915000000000000000n] as const;
const stored: MarketState = { totalSupplyAssets: 1_000_000_000_000n, totalSupplyShares: 10n ** 18n, totalBorrowAssets: 900_000_000_000n, totalBorrowShares: 9n * 10n ** 17n, lastUpdate: 1_000n, fee: 0n };
const rate = (5n * WAD) / 100n / YEAR;

describe("readRate", () => {
  it("accrues Morpho's stored state to the block and reads the spot rate on the accrued state", async () => {
    const seen: { fn: string; args: unknown[] }[] = [];
    const client = {
      getBlock: async () => ({ number: 77n, timestamp: 1_000n + 86_400n }),
      readContract: async ({ functionName, args, blockNumber }: { functionName: string; args: unknown[]; blockNumber: bigint }) => {
        expect(blockNumber).toBe(77n);
        seen.push({ fn: functionName, args });
        if (functionName === "idToMarketParams") return P;
        if (functionName === "market") return [stored.totalSupplyAssets, stored.totalSupplyShares, stored.totalBorrowAssets, stored.totalBorrowShares, stored.lastUpdate, stored.fee];
        if (functionName === "borrowRateView") return rate;
        throw new Error(functionName);
      },
    };
    const r = await readRate(client as never, "0x" + "11".repeat(32) as `0x${string}`);
    const e = accrue(stored, rate, 1_000n + 86_400n);
    expect(r.borrowIndex).toBe(borrowIndex(e));
    expect(r.borrowApr).toBe(rate * YEAR);
    expect(r.utilization).toBe((e.totalBorrowAssets * WAD) / e.totalSupplyAssets);
    // the second rate-model call sees the accrued state (lastUpdate = block time), so it is the rate at this moment
    const calls = seen.filter((s) => s.fn === "borrowRateView");
    expect(calls).toHaveLength(2);
    expect((calls[1]!.args[1] as MarketState).lastUpdate).toBe(1_000n + 86_400n);
  });
});
