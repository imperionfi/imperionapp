// Indexes Imperion's own contracts: every event decoded into imperion_events, and from those the swaps, caps and orders as
// the chain left them. Reads from the deployment block (IMPERION_START_BLOCK) to the head with the same range rules as the
// rate history; a restart resumes from its cursor.
import { decodeEventLog, type Abi, type Log, type PublicClient } from "viem";
import { ImperionSwapsAbi, ImperionCapsAbi, ImperionPositionsAbi, ImperionVaultAbi, ImperionOrdersAbi, RatePoolsAbi, RateOracleAbi, MarginAssetsAbi, ImperionTimelockAbi, ImperionSplitterAbi, ImperionBurnPotAbi } from "imperion-sdk";
import { getLogsSplit, describeRpcError, type GetLogs } from "../chain/client.js";
import { getMeta, setMeta, type DB } from "../db.js";
import type { Contracts } from "../config.js";

const ZERO = "0x0000000000000000000000000000000000000000";

export interface ImperionIndexerDeps {
  db: DB;
  client: Pick<PublicClient, "getBlockNumber" | "getBlock" | "readContract">;
  getLogs: GetLogs;
  contracts: Contracts;
  startBlock: bigint;
  confirmations?: bigint;
}

const jsonArgs = (args: unknown) =>
  JSON.stringify(args, (_k, v) => (typeof v === "bigint" ? v.toString() : typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : v));

export class ImperionIndexer {
  lastError: string | null = null;
  swapToken: `0x${string}` | null = null;
  capToken: `0x${string}` | null = null;
  constructor(readonly d: ImperionIndexerDeps) {}

  get on() {
    return !!this.d.contracts.swaps;
  }

  cursor(): bigint {
    const v = getMeta(this.d.db, "cursor:imperion");
    return v ? BigInt(v) : this.d.startBlock > 0n ? this.d.startBlock - 1n : 0n;
  }

  /** The two position tokens are created by the swaps and caps contracts; their addresses are read once. */
  async tokens() {
    const c = this.d.contracts;
    if (c.swaps && !this.swapToken) this.swapToken = ((await this.d.client.readContract({ address: c.swaps, abi: ImperionSwapsAbi, functionName: "positions" })) as string).toLowerCase() as `0x${string}`;
    if (c.caps && !this.capToken) this.capToken = ((await this.d.client.readContract({ address: c.caps, abi: ImperionCapsAbi, functionName: "positions" })) as string).toLowerCase() as `0x${string}`;
  }

  /** Each contract's events are decoded with its own ABI: an ERC-20 and an ERC-721 Transfer share a topic but not a
   *  layout. */
  abiOf(address: string): Abi | null {
    const c = this.d.contracts;
    const a = address.toLowerCase();
    if (a === c.swaps) return ImperionSwapsAbi as Abi;
    if (a === c.caps) return ImperionCapsAbi as Abi;
    if (a === c.pools) return RatePoolsAbi as Abi;
    if (a === c.rates) return RateOracleAbi as Abi;
    if (a === c.margin) return MarginAssetsAbi as Abi;
    if (a === c.orders) return ImperionOrdersAbi as Abi;
    if (a === c.timelock) return ImperionTimelockAbi as Abi;
    if (a === c.splitter) return ImperionSplitterAbi as Abi;
    if (a === c.burnPot) return ImperionBurnPotAbi as Abi;
    if (a === this.swapToken || a === this.capToken) return ImperionPositionsAbi as Abi;
    if (c.vaults.includes(a as `0x${string}`)) return ImperionVaultAbi as Abi;
    return null;
  }

  addresses(): `0x${string}`[] {
    const c = this.d.contracts;
    return [c.rates, c.margin, c.pools, c.swaps, c.caps, c.orders, c.timelock, c.splitter, c.burnPot, this.swapToken, this.capToken, ...c.vaults].filter((x): x is `0x${string}` => !!x);
  }

  async step(maxRange = 100_000n): Promise<number> {
    if (!this.on) return 0;
    await this.tokens();
    const head = (await this.d.client.getBlockNumber()) - (this.d.confirmations ?? 5n);
    let from = this.cursor() + 1n;
    let n = 0;
    try {
      while (from <= head) {
        const to = from + maxRange - 1n > head ? head : from + maxRange - 1n;
        const logs = await getLogsSplit((a, b) => this.d.getLogs({ address: this.addresses(), fromBlock: a, toBlock: b }), from, to);
        logs.sort((a, b) => (a.blockNumber! === b.blockNumber! ? a.logIndex! - b.logIndex! : a.blockNumber! < b.blockNumber! ? -1 : 1));
        const ts = new Map<bigint, number>();
        for (const b of new Set(logs.map((l) => l.blockNumber!))) ts.set(b, Number((await this.d.client.getBlock({ blockNumber: b })).timestamp));
        this.d.db.transaction(() => {
          for (const l of logs) n += this.apply(l, ts.get(l.blockNumber!)!);
          setMeta(this.d.db, "cursor:imperion", to.toString());
        })();
        await this.maturities();
        from = to + 1n;
      }
      this.lastError = null;
    } catch (e) {
      this.lastError = describeRpcError(e);
      throw e;
    }
    return n;
  }

  /** A swap's Opened event does not carry its end: it is the opening time plus its pool's term, which never changes. */
  private async maturities() {
    const rows = this.d.db.prepare("SELECT DISTINCT pool FROM positions WHERE kind = 'swap' AND maturity IS NULL").all() as { pool: `0x${string}` }[];
    for (const { pool } of rows) {
      if (!this.d.contracts.pools) return;
      const info = (await this.d.client.readContract({ address: this.d.contracts.pools, abi: RatePoolsAbi, functionName: "info", args: [pool] })) as readonly [string, number, number, boolean];
      this.d.db.prepare("UPDATE positions SET maturity = opened_at + ? WHERE kind = 'swap' AND pool = ? AND maturity IS NULL").run(Number(info[2]), pool);
    }
  }

  apply(l: Log, ts: number): number {
    let ev: { eventName: string; args: Record<string, unknown> };
    const abi = this.abiOf(l.address);
    if (!abi) return 0;
    try {
      ev = decodeEventLog({ abi, data: l.data, topics: l.topics as never }) as never;
    } catch {
      return 0; // an event this engine does not know is kept out rather than guessed at
    }
    const db = this.d.db;
    const at = l.address.toLowerCase();
    const tx = l.transactionHash!.toLowerCase();
    db.prepare("INSERT OR IGNORE INTO imperion_events (contract, name, tx, log_index, block, ts, args) VALUES (?,?,?,?,?,?,?)").run(at, ev.eventName, tx, l.logIndex, Number(l.blockNumber), ts, jsonArgs(ev.args));
    const a = ev.args as Record<string, never>;
    const s = (x: unknown) => String(x);
    const c = this.d.contracts;
    if (at === c.swaps) {
      if (ev.eventName === "Opened") {
        db.prepare("INSERT OR REPLACE INTO positions (kind, id, owner, pool, pay_fixed, earn, notional, rate, fee, margin, opened_block, opened_at, maturity, status) VALUES ('swap',?,?,?,?,?,?,?,?,?,?,?,?, 'open')")
          .run(Number(a.id), s(a.owner).toLowerCase(), s(a.pool).toLowerCase(), a.payFixed ? 1 : 0, a.earn ? 1 : 0, s(a.notional), s(a.rate), s(a.fee), s(a.margin), Number(l.blockNumber), ts, null);
      } else if (ev.eventName === "Ended") {
        db.prepare("UPDATE positions SET status = 'ended', ended_how = ?, payout = ?, result = ?, closed_at = ? WHERE kind = 'swap' AND id = ?").run(Number(a.how), s(a.payout), s(a.result), ts, Number(a.id));
      } else if (ev.eventName === "Rolled") {
        db.prepare("UPDATE positions SET rolled_to = ? WHERE kind = 'swap' AND id = ?").run(Number(a.newId), Number(a.oldId));
      }
    } else if (at === c.caps && ev.eventName === "Bought") {
      db.prepare("INSERT OR REPLACE INTO positions (kind, id, owner, pool, pay_fixed, earn, notional, rate, fee, margin, opened_block, opened_at, maturity, status) VALUES ('cap',?,?,?,NULL,NULL,?,?,?,?,?,?,?, 'open')")
        .run(Number(a.id), s(a.owner).toLowerCase(), s(a.pool).toLowerCase(), s(a.notional), s(a.strike), s(a.fee), s(a.premium), Number(l.blockNumber), ts, Number(a.end));
    } else if (at === c.caps && ev.eventName === "Settled") {
      db.prepare("UPDATE positions SET status = 'ended', payout = ?, closed_at = ? WHERE kind = 'cap' AND id = ?").run(s(a.payout), ts, Number(a.id));
    } else if (at === this.swapToken || at === this.capToken) {
      if (ev.eventName === "Transfer" && s(a.to) !== ZERO) {
        db.prepare("UPDATE positions SET owner = ? WHERE kind = ? AND id = ?").run(s(a.to).toLowerCase(), at === this.swapToken ? "swap" : "cap", Number(a.tokenId));
      }
    } else if (at === c.orders) {
      if (ev.eventName === "Placed") {
        db.prepare("INSERT OR REPLACE INTO orders (id, owner, pool, kind, pay_fixed, notional, limit_rate, expiry, status, placed_at) VALUES (?,?,?,?,?,?,?,?, 'open', ?)")
          .run(Number(a.id), s(a.owner).toLowerCase(), s(a.pool).toLowerCase(), Number(a.kind), a.payFixed ? 1 : 0, s(a.notional), s(a.limitRate), Number(a.expiry), ts);
      } else if (ev.eventName === "Executed") {
        db.prepare("UPDATE orders SET status = 'executed', position_id = ? WHERE id = ?").run(Number(a.positionId), Number(a.id));
      } else if (ev.eventName === "Cancelled") {
        db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(Number(a.id));
      }
    }
    return 1;
  }
}
