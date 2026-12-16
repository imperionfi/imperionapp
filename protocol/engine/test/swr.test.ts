import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db.js";
import { loadConfig } from "../src/config.js";
import { Engine } from "../src/engine.js";



const flush = () => new Promise((r) => setImmediate(r));
const made: Engine[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const e of made.splice(0)) await e.stop();
});

const make = (client: unknown = {}) => {
  const e = new Engine({ cfg: { ...loadConfig({}), port: 0 }, client: client as never, db: openDb(":memory:"), getLogs: async () => [] });
  made.push(e);
  return e;
};

describe("swr", () => {
  it("awaits the first read, then answers from the last good read and refreshes behind the request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const e = make();
    let n = 0;
    const fn = async () => ++n;
    expect(await e.swr("k", 1000, fn)).toBe(1);
    expect(await e.swr("k", 1000, fn)).toBe(1); // fresh: no new read
    expect(n).toBe(1);
    vi.advanceTimersByTime(1001);
    expect(await e.swr("k", 1000, fn)).toBe(1); // stale: the old answer at once, a refresh behind it
    await flush();
    expect(n).toBe(2);
    expect(await e.swr("k", 1000, fn)).toBe(2);
    expect(n).toBe(2);
  });

  it("shares one read between callers that arrive together", async () => {
    const e = make();
    let n = 0;
    let open!: (v: string) => void;
    const fn = () => { n++; return new Promise<string>((r) => (open = r)); };
    const a = e.swr("k", 1000, fn);
    const b = e.swr("k", 1000, fn);
    open("v");
    expect(await Promise.all([a, b])).toEqual(["v", "v"]);
    expect(n).toBe(1);
  });

  it("keeps the last good answer when a refresh fails, and fails a first read that fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const e = make();
    let fail = false;
    const fn = async () => { if (fail) throw new Error("node down"); return "good"; };
    await expect(e.swr("x", 1000, async () => { throw new Error("node down"); })).rejects.toThrow("node down");
    expect(await e.swr("k", 1000, fn)).toBe("good");
    fail = true;
    vi.advanceTimersByTime(5000);
    expect(await e.swr("k", 1000, fn)).toBe("good");
    await flush();
    expect(await e.swr("k", 1000, fn)).toBe("good");
    fail = false;
    expect(await e.swr("x", 1000, fn)).toBe("good"); // a failed first read is not cached
  });

  it("keeps keys apart", async () => {
    const e = make();
    expect(await e.swr("a", 1000, async () => 1)).toBe(1);
    expect(await e.swr("b", 1000, async () => 2)).toBe(2);
    expect(await e.swr("a", 1000, async () => 3)).toBe(1);
  });

  it("reports each signing wallet once with its roles, and flags one that is low on gas", async () => {
    const A = "0x00000000000000000000000000000000000000a1" as const;
    const B = "0x00000000000000000000000000000000000000b2" as const;
    const e = make({ getBalance: async ({ address }: { address: string }) => (address === A ? 4_000_000_000_000_000n : 10n ** 18n) });
    e.signers.push({ role: "keeper", address: A }, { role: "burn", address: A }, { role: "other", address: B });
    expect(e.walletStatus().map((w) => [w.roles, w.ethWei, w.low])).toEqual([[["keeper", "burn"], null, null], [["other"], null, null]]);
    await (e as unknown as { readBalances(): Promise<void> }).readBalances();
    expect(e.walletStatus().map((w) => [w.address, w.ethWei, w.low])).toEqual([[A, "4000000000000000", true], [B, "1000000000000000000", false]]);
  });
});
