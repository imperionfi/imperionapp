// Wires the engine together: market discovery, the rate history, the live board, keepers and the API. `main.ts`
// starts it; tests start it against a model of the chain.
import type { Server } from "node:http";
import type { PublicClient } from "viem";
import { makeClient, rawGetLogs, describeRpcError } from "./chain/client.js";
import { loadConfig, type Config } from "./config.js";
import { openDb, type DB } from "./db.js";
import { startApi, Stream, type Handler } from "./api/server.js";
import { discoverMarkets, knownMarkets, marketById, readStates, type MarketSize } from "./morpho/discover.js";
import { RateHistory, historyOf } from "./morpho/history.js";
import { SampledHistory } from "./morpho/sampled.js";
import { RateBoard } from "./board.js";
import { readLoans, type MarketParams } from "imperion-sdk";
import { ImperionReader } from "./imperion/reader.js";
import { lockQuote, capQuote, earnQuote } from "./imperion/quotes.js";
import { ImperionIndexer } from "./imperion/indexer.js";
import { recordCurve, curveOf, curveHistory, lookback, swapView, capView, walletPositions, poolsOf } from "./imperion/views.js";
import { RatePoolsAbi } from "imperion-sdk";
import { recordVaults, vaultView, vaultHistory } from "./imperion/vaults.js";
import { recordChecks, uptime, CHECK_EVERY_S } from "./uptime.js";
import { burnsView } from "./imperion/burns.js";
import { marketParam, walletParam, amountParam, termParam, rateParam, intParam, isId, TERM_DAYS } from "./api/params.js";

export interface Keeper {
  name: string;
  everyMs: number;
  on: boolean;
  run(): Promise<{ detail: string; tx?: string } | null>;
}

/** An error a handler throws to answer 4xx. */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const ID = "(0x[0-9a-fA-F]{64})";
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export class Engine {
  cfg: Config;
  db: DB;
  client: PublicClient;
  stream = new Stream();
  history: RateHistory;
  board: RateBoard;
  sizes: MarketSize[] = [];
  keepers: Keeper[] = [];
  extraRoutes: [RegExp, Handler][] = [];
  server: Server | null = null;
  startedAt = Math.floor(Date.now() / 1000);
  lastBoardAt: number | null = null;
  lastError: string | null = null;
  private timers: NodeJS.Timeout[] = [];
  private stopped = false;
  private busy = new Set<string>();

  constructor(opts: { cfg?: Config; client?: PublicClient; db?: DB; getLogs?: RateHistory["d"]["getLogs"] } = {}) {
    this.cfg = opts.cfg ?? loadConfig();
    this.db = opts.db ?? openDb(this.cfg.dbPath);
    this.client = opts.client ?? makeClient();
    const getLogs = opts.getLogs ?? ((a) => rawGetLogs(this.client, a));
    this.history = new RateHistory({ db: this.db, client: this.client, getLogs });
    this.board = new RateBoard(this.db, this.client, { minSupply: this.cfg.historyMinSupply });
    this.getLogs = getLogs;
    this.reader = new ImperionReader(this.client, this.cfg.contracts);
    this.imperion = new ImperionIndexer({ db: this.db, client: this.client, getLogs, contracts: this.cfg.contracts, startBlock: this.cfg.startBlock });
  }

  keeperStatus() {
    return this.keepers.map((k) => {
      const last = this.db.prepare("SELECT at, ok, detail, tx FROM keeper_runs WHERE name = ? ORDER BY at DESC LIMIT 1").get(k.name) as { at: number; ok: number; detail: string; tx: string | null } | undefined;
      const ok = this.db.prepare("SELECT at FROM keeper_runs WHERE name = ? AND ok = 1 ORDER BY at DESC LIMIT 1").get(k.name) as { at: number } | undefined;
      return { name: k.name, on: k.on, everySeconds: k.everyMs / 1000, lastRunAt: last?.at ?? null, lastOkAt: ok?.at ?? null, lastDetail: last?.detail ?? null, lastError: last && !last.ok ? last.detail : null };
    });
  }

  async runKeeper(k: Keeper) {
    const at = Math.floor(Date.now() / 1000);
    try {
      const r = await k.run();
      this.db.prepare("INSERT INTO keeper_runs (name, at, ok, detail, tx) VALUES (?,?,1,?,?)").run(k.name, at, r?.detail ?? "", r?.tx ?? null);
    } catch (e) {
      this.db.prepare("INSERT INTO keeper_runs (name, at, ok, detail, tx) VALUES (?,?,0,?,NULL)").run(k.name, at, describeRpcError(e));
    }
    this.db.prepare("DELETE FROM keeper_runs WHERE at < ?").run(at - 7 * 86_400);
  }

  /** One status check for the uptime history. */
  checkOnce(at = Math.floor(Date.now() / 1000)) {
    const h = this.health();
    const sources = [
      { name: "rate board", ok: this.lastBoardAt !== null && at - this.lastBoardAt < 120 },
      { name: "rate history", ok: h.history.caughtUp && !h.history.lastError },
      ...(this.imperion.on ? [{ name: "imperion contracts", ok: !this.imperion.lastError }] : []),
    ];
    recordChecks(this.db, { ok: h.ok, sources, keepers: h.keepers.map((k) => ({ name: k.name, on: k.on, lastError: k.lastError })) }, at);
  }

  /** Every pool with its live figures: mid, capacity, value, free liquidity, open notional. */
  async poolsLive() {
    const c = this.cfg.contracts;
    const ps = poolsOf(this.db, c.pools);
    if (!ps.length || !c.pools) return { deployed: !!c.pools, pools: [] };
    const fns = ["pool", "mid", "capacity", "value", "free", "imbalance"] as const;
    const r = (await this.client.multicall({ contracts: ps.flatMap((p) => fns.map((f) => ({ address: c.pools!, abi: RatePoolsAbi, functionName: f, args: [p.id] }))) as never, allowFailure: true })) as { result?: unknown }[];
    return json({
      deployed: true,
      pools: ps.map((p, i) => {
        const g = (k: number) => r[i * fns.length + k]?.result ?? null;
        const mid = g(1) as readonly [bigint, boolean] | null;
        return { ...p, collateralSymbol: marketById(this.db, p.market)?.collateralSymbol ?? null, view: g(0), mid: mid?.[0] ?? null, ready: mid?.[1] ?? false, capacity: g(2), value: g(3), free: g(4), imbalance: g(5) };
      }),
    });
  }

  getLogs: RateHistory["d"]["getLogs"];
  reader!: ImperionReader;
  imperion!: ImperionIndexer;
  private loanCache = new Map<string, { at: number; body: unknown }>();

  paramsOf(id: string): MarketParams | null {
    const m = marketById(this.db, id);
    return m ? { loanToken: m.loanToken, collateralToken: m.collateralToken, oracle: m.oracle, irm: m.irm, lltv: m.lltv } : null;
  }

  /** A wallet's loans on every market on the board, kept for 15 seconds. */
  async walletLoans(wallet: `0x${string}`) {
    const hit = this.loanCache.get(wallet);
    if (hit && Date.now() - hit.at < 15_000) return hit.body;
    const ms = this.board.tracked.map((m) => ({ id: m.id, params: this.paramsOf(m.id)! }));
    const loans = await readLoans(this.client, wallet, ms);
    const body = json({ wallet, loans: loans.map((l) => ({ ...l, collateralSymbol: marketById(this.db, l.market)?.collateralSymbol ?? null })) });
    if (this.loanCache.size > 5_000) this.loanCache.clear();
    this.loanCache.set(wallet, { at: Date.now(), body });
    return body;
  }

  /** Finds new USDG markets and re-reads every market's size. */
  async discoverOnce() {
    if (this.cfg.historyMode === "sampled") await (this.sampled ??= new SampledHistory({ db: this.db, client: this.client })).seed();
    else await discoverMarkets({ db: this.db, client: this.client, getLogs: this.getLogs });
    this.sizes = await readStates({ client: this.client }, knownMarkets(this.db));
    await this.board.retrack();
  }

  async boardOnce() {
    const b = await this.board.refresh();
    if (this.cfg.contracts.pools) await recordCurve(this.db, this.client, this.cfg.contracts, b.at).catch(() => []);
    if (this.cfg.contracts.vaults.length) await recordVaults(this.db, this.client, this.cfg.contracts, b.at).catch(() => undefined);
    this.lastBoardAt = Math.floor(Date.now() / 1000);
    this.stream.send("board", { at: b.at, block: b.block, rows: b.rows.map((r) => ({ id: r.id, borrowApr: r.borrowApr, supplyApr: r.supplyApr, avgBorrowApr: r.avgBorrowApr, utilization: r.utilization })) });
    return b;
  }

  sampled: SampledHistory | null = null;
  private sampledDone = false;
  private async sampledOnce() {
    const h = (this.sampled ??= new SampledHistory({ db: this.db, client: this.client }));
    try {
      if (!this.sampledDone) {
        await h.backfill();
        this.sampledDone = true;
      }
      await h.follow();
      h.lastError = null;
    } catch (e) {
      h.lastError = describeRpcError(e);
      throw e;
    }
  }

  async historyOnce(maxSteps = 20) {
    if (this.cfg.historyMode === "sampled") return this.sampledOnce();
    return this.history.step(maxSteps);
  }

  health() {
    const now = Math.floor(Date.now() / 1000);
    const boardOk = this.lastBoardAt !== null && now - this.lastBoardAt < 120;
    const behind = this.history.behind();
    return {
      ok: boardOk && !this.lastError,
      engine: { startedAt: this.startedAt, version: this.cfg.version, lastBoardAt: this.lastBoardAt, lastError: this.lastError },
      history: this.cfg.historyMode === "sampled" ? { throughBlock: this.board.board?.block ?? "0", chainHead: this.board.board?.block ?? null, behindBlocks: "0", caughtUp: this.sampledDone, lastError: this.sampled?.lastError ?? null } : { throughBlock: this.history.cursor().toString(), chainHead: this.history.head?.toString() ?? null, behindBlocks: behind > 0n ? behind.toString() : "0", caughtUp: behind <= 0n, lastError: this.history.lastError },
      markets: { usdg: this.sizes.length, live: this.sizes.filter((s) => s.live).length, tracked: this.board.tracked.length },
      imperion: { deployed: !!this.cfg.contracts.swaps, throughBlock: this.imperion.on ? this.imperion.cursor().toString() : null, lastError: this.imperion.lastError },
      keepers: this.keeperStatus(),
      wallets: this.walletStatus(),
      stream: { clients: this.stream.size },
    };
  }

  marketJson(s: MarketSize) {
    return json({
      id: s.id,
      loanToken: s.loanToken,
      collateral: { token: s.collateralToken, symbol: s.collateralSymbol, name: s.collateralName, decimals: s.collateralDecimals },
      oracle: s.oracle,
      irm: s.irm,
      lltv: s.lltv,
      createdBlock: s.createdBlock,
      live: s.live,
      supplied: s.state.totalSupplyAssets,
      borrowed: s.state.totalBorrowAssets,
      utilization: s.utilization,
      fee: s.state.fee,
    });
  }

  routes(): [RegExp, Handler][] {
    return [
      [/^\/healthz$/, () => ({ ok: true })],
      [/^\/api\/health$/, () => this.health()],
      [/^\/api\/status$/, () => this.health()],
      [/^\/api\/uptime$/, (_r, u) => uptime(this.db, Math.floor(Date.now() / 1000), intParam(u, "hours", 24, 1, 168))],
      [/^\/api\/markets$/, (_r, u) => {
        const all = u.searchParams.get("all") === "1";
        const list = [...this.sizes].sort((a, b) => (b.state.totalSupplyAssets > a.state.totalSupplyAssets ? 1 : b.state.totalSupplyAssets < a.state.totalSupplyAssets ? -1 : 0));
        // a sampled engine knows only its listed markets, so it gives no count of all of them
        return { count: this.cfg.historyMode === "sampled" ? 0 : this.sizes.length, live: this.sizes.filter((s) => s.live).length, markets: (all ? list : list.filter((s) => s.live)).map((s) => this.marketJson(s)) };
      }],
      [/^\/api\/board$/, () => this.board.board ?? { at: null, block: null, window: null, rows: [] }],
      [new RegExp(`^/api/markets/${ID}$`), (_r, _u, m) => {
        const id = m[1]!.toLowerCase();
        const s = this.sizes.find((x) => x.id === id);
        const known = marketById(this.db, id);
        if (!s && !known) return undefined;
        const first = this.db.prepare("SELECT MIN(ts) AS ts, COUNT(*) AS n FROM accruals WHERE market = ?").get(id) as { ts: number | null; n: number };
        return { market: s ? this.marketJson(s) : json(known), rate: this.board.row(id), history: { from: first.ts, accruals: first.n } };
      }],
      [new RegExp(`^/api/markets/${ID}/history$`), (_r, u, m) => {
        const id = m[1]!.toLowerCase();
        if (!marketById(this.db, id)) return undefined;
        const bucket = u.searchParams.get("bucket") ?? "day";
        if (bucket !== "hour" && bucket !== "day") throw new HttpError(400, "bucket is hour or day");
        const from = Number(u.searchParams.get("from") ?? 0);
        const to = Number(u.searchParams.get("to") ?? 2 ** 40);
        if (!Number.isFinite(from) || !Number.isFinite(to)) throw new HttpError(400, "from and to are unix seconds");
        return { id, bucket, points: historyOf(this.db, id, { from, to, bucket }) };
      }],
      [/^\/api\/wallet\/(0x[0-9a-fA-F]{40})\/loans$/, (_r, _u, m) => this.walletLoans(m[1]!.toLowerCase() as `0x${string}`)],
      [/^\/api\/quote\/lock$/, (_r, u) => {
        const market = marketParam(u);
        const params = this.paramsOf(market);
        if (!params) throw new HttpError(404, "not a Morpho market that lends USDG");
        const wallet = walletParam(u);
        const notional = amountParam(u, "notional");
        if (!wallet && notional === null) throw new HttpError(400, "give a wallet (to size the lock to its loan) or a notional");
        return lockQuote(this.client, this.board, this.reader, { market, term: termParam(u), wallet, notional }, params);
      }],
      [/^\/api\/quote\/earn$/, (_r, u) => {
        const market = marketParam(u);
        if (!this.paramsOf(market)) throw new HttpError(404, "not a Morpho market that lends USDG");
        const amount = amountParam(u, "amount");
        if (!amount) throw new HttpError(400, "give an amount (raw USDG units)");
        return earnQuote(this.board, this.reader, market, termParam(u), amount);
      }],
      [/^\/api\/quote\/cap$/, (_r, u) => {
        const market = marketParam(u);
        if (!this.paramsOf(market)) throw new HttpError(404, "not a Morpho market that lends USDG");
        const notional = amountParam(u, "notional");
        const strike = rateParam(u, "strike");
        if (!notional || strike === null) throw new HttpError(400, "give a notional (raw USDG units) and a strike (WAD a year)");
        return capQuote(this.board, this.reader, { market, term: termParam(u), notional, strike });
      }],
      [/^\/api\/pools$/, () => this.poolsLive()],
      [/^\/api\/curve$/, (_r, u) => {
        const market = marketParam(u);
        const row = this.board.row(market);
        return curveOf(this.db, this.cfg.contracts, market, row ? { borrow: row.avgBorrowApr, supply: row.avgSupplyApr } : null);
      }],
      [/^\/api\/curve\/history$/, (_r, u) => {
        const pool = u.searchParams.get("pool");
        if (!isId(pool)) throw new HttpError(400, "pool is a pool id (0x and 64 hex characters)");
        return curveHistory(this.db, pool, Number(u.searchParams.get("from") ?? 0) || 0, Number(u.searchParams.get("to") ?? 2 ** 40) || 2 ** 40);
      }],
      [/^\/api\/lookback$/, (_r, u) => {
        const market = marketParam(u);
        const row = this.board.row(market);
        if (!row) throw new HttpError(404, "not a market on the board");
        const days = intParam(u, "days", 30, 1, 365);
        const notional = amountParam(u, "notional") ?? 1_000_000_000_000n;
        // the lock rate then is the pool's for the same term when `days` is one of Imperion's terms, else the 30 day pool's
        const poolDays = TERM_DAYS.includes(days) ? days : 30;
        const pool = this.cfg.contracts.pools ? this.reader.pool(market, "borrow", BigInt(poolDays) * 86_400n) : null;
        return lookback(this.db, market, days, notional, this.board.board!.at, BigInt(row.borrowIndex), pool, poolDays);
      }],
      [/^\/api\/positions\/(\d{1,12})$/, (_r, _u, m) => this.swr(`pos:${m[1]}`, 10_000, () => swapView(this.db, this.client, this.cfg.contracts, Number(m[1])))],
      [/^\/api\/caps\/(\d{1,12})$/, (_r, _u, m) => this.swr(`cap:${m[1]}`, 10_000, () => capView(this.db, this.client, this.cfg.contracts, Number(m[1])))],
      [/^\/api\/wallet\/(0x[0-9a-fA-F]{40})\/positions$/, (_r, _u, m) => walletPositions(this.db, m[1]!)],
      [/^\/api\/vaults$/, () => this.swr("vaults", 15_000, async () => {
        const now = this.board.board?.at ?? Math.floor(Date.now() / 1000);
        const vs = [];
        for (const v of this.cfg.contracts.vaults) vs.push(await vaultView(this.db, this.client, this.cfg.contracts, v, now));
        return { deployed: this.cfg.contracts.vaults.length > 0, vaults: vs };
      })],
      [/^\/api\/vaults\/(0x[0-9a-fA-F]{40})$/, (_r, _u, m) => {
        const v = m[1]!.toLowerCase() as `0x${string}`;
        if (!this.cfg.contracts.vaults.includes(v)) return undefined;
        return this.swr(`vault:${v}`, 15_000, () => vaultView(this.db, this.client, this.cfg.contracts, v, this.board.board?.at ?? Math.floor(Date.now() / 1000)));
      }],
      [/^\/api\/vaults\/(0x[0-9a-fA-F]{40})\/history$/, (_r, u, m) => {
        const v = m[1]!.toLowerCase();
        if (!this.cfg.contracts.vaults.includes(v as `0x${string}`)) return undefined;
        return vaultHistory(this.db, v, Number(u.searchParams.get("from") ?? 0) || 0);
      }],
      [/^\/api\/contracts$/, () => ({ chainId: 4663, deployed: !!this.cfg.contracts.swaps, contracts: this.cfg.contracts, startBlock: this.cfg.startBlock.toString() })],
      [/^\/api\/burns$/, (_r, u) => this.burns(intParam(u, "limit", 100, 1, 500))],
      [/^\/api\/keepers$/, () => ({ keepers: this.keeperStatus(), wallets: this.walletStatus() })],
      ...this.extraRoutes,
    ];
  }

  // Views that read the chain while someone waits (burns, vaults, one position) answer from the last good read at once
  // and refresh it behind the request, so a slow public node never makes a page wait or fall back. The first read of a
  // key is awaited; after that the answer is never older than `ttlMs` plus one refresh.
  private swrCache = new Map<string, { at: number; v: unknown }>();
  private swrBusy = new Map<string, Promise<void>>();
  async swr<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    // One read per key at a time: callers that arrive while it runs share it.
    const refresh = (): Promise<void> => {
      let p = this.swrBusy.get(key);
      if (!p) {
        p = (async () => {
          const v = await fn();
          this.swrCache.delete(key);
          this.swrCache.set(key, { at: Date.now(), v });
          if (this.swrCache.size > 2000) this.swrCache.delete(this.swrCache.keys().next().value!);
        })().finally(() => this.swrBusy.delete(key));
        this.swrBusy.set(key, p);
      }
      return p;
    };
    const hit = this.swrCache.get(key);
    if (hit) {
      if (Date.now() - hit.at > ttlMs) refresh().catch(() => {});
      return hit.v as T;
    }
    await refresh();
    return this.swrCache.get(key)!.v as T;
  }

  private burns(limit: number) {
    return this.swr(`burns:${limit}`, 15_000, () => burnsView(this.db, this.client, this.cfg.contracts, limit));
  }

  // The wallets the keepers sign with, and their ETH, read every minute. A wallet under LOW_GAS_WEI is flagged on
  // /api/keepers and /api/health, so it is topped up before a keeper ever fails for want of gas.
  signers: { role: string; address: `0x${string}` }[] = [];
  private balances = new Map<string, { wei: bigint; at: number }>();
  static LOW_GAS_WEI = 5_000_000_000_000_000n; // 0.005 ETH
  private async readBalances() {
    for (const s of this.signers) {
      const wei = await this.client.getBalance({ address: s.address });
      this.balances.set(s.address.toLowerCase(), { wei, at: Math.floor(Date.now() / 1000) });
    }
  }
  walletStatus() {
    const seen = new Set<string>();
    return this.signers.filter((s) => !seen.has(s.address.toLowerCase()) && seen.add(s.address.toLowerCase())).map((s) => {
      const b = this.balances.get(s.address.toLowerCase());
      return {
        roles: this.signers.filter((x) => x.address.toLowerCase() === s.address.toLowerCase()).map((x) => x.role),
        address: s.address,
        ethWei: b ? b.wei.toString() : null,
        readAt: b?.at ?? null,
        low: b ? b.wei < Engine.LOW_GAS_WEI : null,
      };
    });
  }

  private loop(name: string, everyMs: number, fn: () => Promise<unknown>) {
    const tick = async () => {
      if (this.stopped || this.busy.has(name)) return;
      this.busy.add(name);
      try {
        await fn();
        if (name === "board") this.lastError = null;
      } catch (e) {
        this.lastError = `${name}: ${describeRpcError(e)}`;
      } finally {
        this.busy.delete(name);
      }
    };
    void tick();
    const t = setInterval(tick, everyMs);
    t.unref();
    this.timers.push(t);
  }

  async start(opts: { api?: boolean } = {}) {
    await this.discoverOnce().catch((e) => (this.lastError = `discover: ${describeRpcError(e)}`));
    this.loop("board", this.cfg.pollMs * 3, () => this.boardOnce());
    this.loop("history", this.cfg.pollMs, () => this.historyOnce());
    this.loop("discover", 10 * 60_000, () => this.discoverOnce());
    this.loop("checks", CHECK_EVERY_S * 1000, async () => this.checkOnce());
    if (this.imperion.on) this.loop("imperion", this.cfg.pollMs, () => this.imperion.step());
    if (this.cfg.contracts.burnPot) this.loop("burns", 15_000, () => this.burns(100));
    if (this.signers.length) this.loop("balances", 60_000, () => this.readBalances());
    for (const k of this.keepers.filter((x) => x.on)) this.loop(`keeper:${k.name}`, k.everyMs, () => this.runKeeper(k));
    if (opts.api !== false) this.server = await startApi(this.cfg.port, this.cfg.host, { routes: this.routes() }, this.stream);
  }

  async stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.stream.close();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    this.db.close();
  }
}
