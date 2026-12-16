// The Imperion client: everything the engine serves, direct reads from the chain, and unsigned transactions for every
// action (the caller's wallet signs them). Read-only and keyless.
import { encodeFunctionData, maxUint256, type PublicClient } from "viem";
import { createPublicClient, http } from "viem";
import { robinhoodChain, PUBLIC_RPC, CHAIN_ID } from "./chain.js";
import { USDG, MORPHO } from "./addresses.js";
import { Erc20Abi, IrmAbi, MorphoAbi, MorphoOracleAbi } from "./abis.js";
import { ImperionSwapsAbi, ImperionCapsAbi, ImperionOrdersAbi, ImperionVaultAbi } from "./imperion-abis.js";
import { readRate } from "./rates.js";
import { readLoans } from "./loans.js";
import { poolId, termDays, type Side } from "./terms.js";
import { accrue, debtOf, type MarketParams, type MarketState } from "./morpho.js";
import { collateralValue, ltvOf, safeBorrow, safeLtv, withSlip, type FixedLoan, type FixedLoanCall, type FixedLoanInput, type LoanMarket } from "./fixed-loan.js";
import { sameAddress } from "./addresses.js";
import { gasWithRoom } from "./gas.js";

export interface ImperionAddresses {
  timelock: `0x${string}` | null;
  rates: `0x${string}` | null;
  margin: `0x${string}` | null;
  pools: `0x${string}` | null;
  swaps: `0x${string}` | null;
  caps: `0x${string}` | null;
  orders: `0x${string}` | null;
  lens: `0x${string}` | null;
  splitter: `0x${string}` | null;
  burnPot: `0x${string}` | null;
  vaults: `0x${string}`[];
  feeds: `0x${string}`[];
}

export interface Tx {
  chainId: number;
  to: `0x${string}`;
  data: `0x${string}`;
  value: bigint;
  description: string;
}

export interface ImperionOptions {
  /** the engine's API root; defaults to the public engine at https://imperion.example/api/engine */
  engineUrl?: string;
  rpcUrl?: string;
  client?: PublicClient;
  fetch?: typeof fetch;
  /** Imperion's contract addresses; read from the engine's /contracts when not given */
  contracts?: Partial<ImperionAddresses>;
}

export class EngineError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Q = Record<string, string | number | bigint | boolean | null | undefined>;
const qs = (q: Q) => {
  const p = Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return p.length ? "?" + p.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&") : "";
};
const days = termDays;

/** The public, read-only Imperion engine behind imperion.example. */
export const DEFAULT_ENGINE_URL = "https://imperion.example/api/engine";

export class Imperion {
  readonly engineUrl: string;
  readonly client: PublicClient;
  private f: typeof fetch;
  private addrs: Partial<ImperionAddresses> | null;

  constructor(o: ImperionOptions = {}) {
    this.engineUrl = (o.engineUrl ?? DEFAULT_ENGINE_URL).replace(/\/$/, "");
    this.client = o.client ?? (createPublicClient({ chain: robinhoodChain, transport: http(o.rpcUrl ?? PUBLIC_RPC) }) as PublicClient);
    // called bare, never as a method of this object: a browser's fetch refuses any `this` but its window
    const f = o.fetch ?? fetch;
    this.f = (input, init) => f(input, init);
    this.addrs = o.contracts ?? null;
  }

  // ---------- the engine ----------

  async get<T = unknown>(path: string, q: Q = {}): Promise<T> {
    if (!this.engineUrl) throw new EngineError(0, "no engineUrl: rates, history and quotes come from an Imperion engine");
    const r = await this.f(`${this.engineUrl}${path}${qs(q)}`, { headers: { accept: "application/json" } });
    const body = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) throw new EngineError(r.status, body.error ?? `the engine answered ${r.status}`);
    return body as T;
  }

  board() { return this.get<Board>("/board"); }
  markets(all = false) { return this.get<{ count: number; live: number; markets: unknown[] }>("/markets", { all: all ? 1 : undefined }); }
  market(id: string) { return this.get(`/markets/${id}`); }
  history(id: string, o: { bucket?: "hour" | "day"; from?: number; to?: number } = {}) { return this.get<{ points: HistoryPoint[] }>(`/markets/${id}/history`, o); }
  curve(market: string) { return this.get(`/curve`, { market }); }
  curveHistory(pool: string, o: { from?: number; to?: number } = {}) { return this.get(`/curve/history`, { pool, ...o }); }
  pools() { return this.get(`/pools`); }
  lookback(market: string, o: { days?: number; notional?: bigint } = {}) { return this.get(`/lookback`, { market, ...o }); }
  walletLoans(wallet: string) { return this.get<{ wallet: string; loans: unknown[] }>(`/wallet/${wallet}/loans`); }
  walletPositions(wallet: string) { return this.get(`/wallet/${wallet}/positions`); }
  position(id: number | bigint) { return this.get(`/positions/${id}`); }
  cap(id: number | bigint) { return this.get(`/caps/${id}`); }
  quoteLock(o: { market: string; term?: number | bigint; wallet?: string; notional?: bigint }) { return this.get<Quote>(`/quote/lock`, { market: o.market, term: o.term === undefined ? undefined : days(o.term), wallet: o.wallet, notional: o.notional }); }
  quoteEarn(o: { market: string; term?: number | bigint; amount: bigint }) { return this.get<Quote>(`/quote/earn`, { market: o.market, term: o.term === undefined ? undefined : days(o.term), amount: o.amount }); }
  quoteCap(o: { market: string; term?: number | bigint; notional: bigint; strike: bigint }) { return this.get<Quote>(`/quote/cap`, { market: o.market, term: o.term === undefined ? undefined : days(o.term), notional: o.notional, strike: o.strike }); }
  vaults() { return this.get(`/vaults`); }
  vault(address: string) { return this.get(`/vaults/${address}`); }
  vaultHistory(address: string, from?: number) { return this.get(`/vaults/${address}/history`, { from }); }
  burns() { return this.get(`/burns`); }
  health() { return this.get(`/health`); }
  uptime(hours?: number) { return this.get(`/uptime`, { hours }); }
  keepers() { return this.get(`/keepers`); }

  /** Imperion's contract addresses: as given, or from the engine. */
  async contracts(): Promise<Partial<ImperionAddresses>> {
    if (!this.addrs) this.addrs = (await this.get<{ contracts: Partial<ImperionAddresses> }>("/contracts")).contracts;
    return this.addrs;
  }

  private async need(k: keyof Omit<ImperionAddresses, "vaults" | "feeds">): Promise<`0x${string}`> {
    const a = (await this.contracts())[k] as `0x${string}` | null | undefined;
    if (!a) throw new EngineError(0, `Imperion's ${k} contract is not deployed yet`);
    return a;
  }

  // ---------- the chain, directly ----------

  /** One Morpho market's real rate now, read from the chain. */
  readRate(market: `0x${string}`) {
    return readRate(this.client, market);
  }

  /** A wallet's Morpho loans on the given markets, read from the chain. */
  readLoans(wallet: `0x${string}`, markets: { id: `0x${string}`; params: MarketParams }[]) {
    return readLoans(this.client, wallet, markets, MORPHO.blue as `0x${string}`);
  }

  poolId(market: `0x${string}`, side: Side, term: bigint | number) {
    return poolId(market, side, BigInt(termDays(term)) * 86_400n);
  }

  // ---------- unsigned transactions ----------

  private tx(to: `0x${string}`, data: `0x${string}`, description: string): Tx {
    return { chainId: CHAIN_ID, to, data, value: 0n, description };
  }

  /** The gas limit to send one prepared call with, from `from`: an estimate against the chain as it is now, with
   *  room for a dearer block (see `gasWithRoom`). Ask only once the calls before it have landed, since each of them
   *  changes what this one does. Throws, with the reason, when the call would revert as things stand. */
  async gasFor(tx: Pick<Tx, "to" | "data"> & { value?: bigint }, from: `0x${string}`): Promise<bigint> {
    return gasWithRoom(await this.client.estimateGas({ account: from, to: tx.to, data: tx.data, value: tx.value ?? 0n }));
  }

  /** An approval of USDG for `spender` when the wallet's allowance is short (none otherwise). */
  async approvals(wallet: `0x${string}`, spender: `0x${string}`, amount: bigint, token: `0x${string}` = USDG): Promise<Tx[]> {
    const have = (await this.client.readContract({ address: token, abi: Erc20Abi, functionName: "allowance", args: [wallet, spender] })) as bigint;
    if (have >= amount) return [];
    return [this.tx(token, encodeFunctionData({ abi: Erc20Abi, functionName: "approve", args: [spender, maxUint256] }), `approve ${token === USDG ? "USDG" : token} for ${spender}`)];
  }

  /** Lock a rate (or open any swap): approval if needed, then open. `fee` is the most fee to allow for. */
  async prepareSwap(o: SwapInput): Promise<Tx[]> {
    const swaps = await this.need("swaps");
    const deadline = o.deadline ?? BigInt(Math.floor(Date.now() / 1000) + 600);
    const p = { pool: o.pool, payFixed: o.payFixed, notional: o.notional, margin: o.margin, limitRate: o.limitRate, lossLimit: o.lossLimit ?? 0n, autoRoll: o.autoRoll ?? false, rollLimit: o.rollLimit ?? 0n, linkLoan: o.linkLoan ?? false, recipient: o.wallet, deadline };
    return [
      ...(await this.approvals(o.wallet, swaps, o.margin + o.maxFee)),
      this.tx(swaps, encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "open", args: [p] }), `${o.payFixed ? "pay" : "receive"} a fixed rate on ${o.notional} USDG units`),
    ];
  }

  /** Lock the rate of a Morpho loan: a payer swap on the borrow rate linked to the wallet's loan. */
  prepareLock(o: Omit<SwapInput, "payFixed" | "linkLoan">) {
    return this.prepareSwap({ ...o, payFixed: true, linkLoan: true });
  }

  /** What a loan on a Morpho USDG market starts from, read from the chain at one moment: the market's parameters, its
   *  oracle's price, the USDG it can still lend, and (given a wallet) the collateral it has posted, what it owes with
   *  interest accrued to the block, and the collateral and USDG it holds. */
  async readLoanMarket(market: `0x${string}`, wallet?: `0x${string}`): Promise<LoanMarket> {
    const morpho = MORPHO.blue as `0x${string}`;
    const read = <T>(address: `0x${string}`, abi: unknown, functionName: string, args: unknown[] = []) => this.client.readContract({ address, abi, functionName, args } as never) as Promise<T>;
    const tuple = <T extends object>(r: unknown, keys: (keyof T)[]): T => (Array.isArray(r) ? (Object.fromEntries(keys.map((k, i) => [k, r[i]])) as T) : (r as T));
    const params = tuple<MarketParams>(await read(morpho, MorphoAbi, "idToMarketParams", [market]), ["loanToken", "collateralToken", "oracle", "irm", "lltv"]);
    if (!sameAddress(params.loanToken, USDG)) throw new RangeError("this is not a Morpho USDG market");
    const [stateRaw, posRaw, price, held, usdgHeld, block] = await Promise.all([
      read(morpho, MorphoAbi, "market", [market]),
      wallet ? read(morpho, MorphoAbi, "position", [market, wallet]) : [0n, 0n, 0n],
      read<bigint>(params.oracle, MorphoOracleAbi, "price"),
      wallet ? read<bigint>(params.collateralToken, Erc20Abi, "balanceOf", [wallet]) : 0n,
      wallet ? read<bigint>(USDG, Erc20Abi, "balanceOf", [wallet]) : 0n,
      this.client.getBlock({ blockTag: "latest" }),
    ]);
    const stored = tuple<MarketState>(stateRaw, ["totalSupplyAssets", "totalSupplyShares", "totalBorrowAssets", "totalBorrowShares", "lastUpdate", "fee"]);
    const pos = tuple<{ supplyShares: bigint; borrowShares: bigint; collateral: bigint }>(posRaw, ["supplyShares", "borrowShares", "collateral"]);
    // interest accrued to this block, as Morpho will accrue it inside the borrow
    const perSecond = await read<bigint>(params.irm, IrmAbi, "borrowRateView", [params, stored]).catch(() => 0n);
    const state = accrue(stored, perSecond, block.timestamp);
    return {
      market,
      params,
      price,
      liquidity: state.totalSupplyAssets > state.totalBorrowAssets ? state.totalSupplyAssets - state.totalBorrowAssets : 0n,
      posted: pos.collateral,
      debt: debtOf(pos.borrowShares, state),
      held,
      usdgHeld,
      at: block.timestamp,
    };
  }

  /** A fixed-rate loan in one step: the ordered, unsigned calls that post collateral on Morpho, borrow USDG and lock
   *  the rate of exactly that amount for the term. In order: an approval of the collateral for Morpho (if short),
   *  `supplyCollateral`, `borrow`, an approval of USDG for Imperion (if short), then the lock. Send them as one batch
   *  (EIP-5792 `wallet_sendCalls`) or one after another, each with the gas limit `gasFor` gives once the call
   *  before it has landed.
   *
   *  The loan must open at or under the safe LTV (four fifths of the market's liquidation LTV) and inside what the
   *  market can lend; anything else throws a `RangeError` before a call is built. The lock is the engine's real quote.
   *  When there is none (no pool for the market, or no liquidity in it) `lock.available` is false with the reason and
   *  `calls` is empty, unless `borrowOnly` was asked for: then the calls stop after the borrow, at the floating rate. */
  async prepareFixedLoan(o: FixedLoanInput): Promise<FixedLoan> {
    const morpho = MORPHO.blue as `0x${string}`;
    const term = termDays(o.term ?? 30);
    if (o.borrow <= 0n) throw new RangeError("the amount to borrow must be more than zero");
    if (o.collateral < 0n) throw new RangeError("collateral cannot be negative");
    const { params, price, liquidity, posted, debt: before, held, usdgHeld, at } = await this.readLoanMarket(o.market, o.wallet);

    const after = before + o.borrow;
    const total = posted + o.collateral;
    const allowed = safeBorrow(total, price, params.lltv);
    if (o.collateral > held) throw new RangeError(`the wallet holds ${held} units of the collateral, less than the ${o.collateral} to post`);
    if (after > allowed) throw new RangeError(`this collateral safely borrows at most ${allowed} USDG units in all (LTV ${safeLtv(params.lltv)} of 1e18); ${after} was asked for`);
    if (o.borrow > liquidity) throw new RangeError(`the market can lend ${liquidity} USDG units right now, less than the ${o.borrow} asked for`);

    const tag = (txs: Tx[], last: FixedLoanCall["step"]): FixedLoanCall[] => txs.map((t, i) => ({ ...t, step: i === txs.length - 1 ? last : "approve" }));
    const calls: FixedLoanCall[] = [];
    if (o.collateral > 0n) {
      calls.push(
        ...tag(
          [
            ...(await this.approvals(o.wallet, morpho, o.collateral, params.collateralToken)),
            this.tx(morpho, encodeFunctionData({ abi: MorphoAbi, functionName: "supplyCollateral", args: [params, o.collateral, o.wallet, "0x"] }), `post ${o.collateral} units of collateral on Morpho`),
          ],
          "supplyCollateral",
        ),
      );
    }
    calls.push({ ...this.tx(morpho, encodeFunctionData({ abi: MorphoAbi, functionName: "borrow", args: [params, o.borrow, 0n, o.wallet, o.wallet] }), `borrow ${o.borrow} USDG units from Morpho`), step: "borrow" });

    const q = (await this.quoteLock({ market: o.market, term, notional: o.borrow }).catch((e: unknown) => (o.borrowOnly ? null : Promise.reject(e)))) as (Quote & { todayApr?: string | null; costAtToday?: string | null; pool?: string; lockedRate?: string; fee?: string; lockedCost?: string; initialMargin?: string }) | null;
    const lock: FixedLoan["lock"] = { available: false, reason: null, pool: null, rate: null, maxRate: null, fee: null, margin: null, cost: null };
    let fixed = false;
    if (q?.available && q.pool && q.lockedRate && q.fee && q.initialMargin) {
      const rate = BigInt(q.lockedRate);
      const fee = BigInt(q.fee);
      const least = BigInt(q.initialMargin);
      const margin = o.margin ?? least;
      Object.assign(lock, { available: true, pool: q.pool as `0x${string}`, rate, maxRate: o.maxRate ?? withSlip(rate, true), fee, margin, cost: q.lockedCost ? BigInt(q.lockedCost) : null });
      if (!o.borrowOnly) {
        if (margin < least) throw new RangeError(`the lock needs at least ${least} USDG units of margin`);
        const maxFee = fee + fee / 10n + 1n;
        // the margin and the fee are paid in USDG, which the borrow has just put in the wallet; the lock's deadline
        // is half an hour on the chain's own clock, so a computer whose clock is off cannot make it expire early
        if (usdgHeld + o.borrow < margin + maxFee) throw new RangeError(`the lock takes ${margin + maxFee} USDG units for margin and fee, more than the wallet will hold after borrowing`);
        calls.push(...tag(await this.prepareLock({ pool: lock.pool!, notional: o.borrow, margin, maxFee, limitRate: lock.maxRate!, wallet: o.wallet, autoRoll: o.autoRoll, deadline: o.deadline ?? at + 1800n }), "lock"));
        fixed = true;
      }
    } else {
      lock.reason = q ? (q.reason ?? "the rate is not available") : "the engine did not answer";
    }

    return {
      market: o.market,
      params,
      term,
      collateral: { token: params.collateralToken, added: o.collateral, total, price, value: collateralValue(total, price) },
      debt: { before, borrow: o.borrow, after },
      ltv: ltvOf(after, total, price) ?? 0n,
      lltv: params.lltv,
      safeLtv: safeLtv(params.lltv),
      safeBorrow: allowed,
      liquidity,
      floating: { apr: q?.todayApr ? BigInt(q.todayApr) : null, cost: q?.costAtToday ? BigInt(q.costAtToday) : null },
      lock,
      fixed,
      calls: fixed || o.borrowOnly ? calls : [],
    };
  }

  /** Earn a fixed rate: approval if needed, then one deposit into Morpho with its rate locked. */
  async prepareEarn(o: { pool: `0x${string}`; amount: bigint; minRate: bigint; wallet: `0x${string}`; autoRoll?: boolean; rollLimit?: bigint; deadline?: bigint }): Promise<Tx[]> {
    const swaps = await this.need("swaps");
    const e = { pool: o.pool, amount: o.amount, minRate: o.minRate, autoRoll: o.autoRoll ?? false, rollLimit: o.rollLimit ?? 0n, recipient: o.wallet, deadline: o.deadline ?? BigInt(Math.floor(Date.now() / 1000) + 600) };
    return [...(await this.approvals(o.wallet, swaps, o.amount)), this.tx(swaps, encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "openEarn", args: [e] }), `earn a fixed rate on ${o.amount} USDG units`)];
  }

  /** Buy a rate cap: approval if needed, then buy (premium and fee paid once, at most `maxCost`). */
  async prepareCap(o: { pool: `0x${string}`; notional: bigint; strike: bigint; maxCost: bigint; wallet: `0x${string}`; deadline?: bigint }): Promise<Tx[]> {
    const caps = await this.need("caps");
    const d = o.deadline ?? BigInt(Math.floor(Date.now() / 1000) + 600);
    return [...(await this.approvals(o.wallet, caps, o.maxCost)), this.tx(caps, encodeFunctionData({ abi: ImperionCapsAbi, functionName: "buy", args: [o.pool, o.notional, o.strike, o.maxCost, o.wallet, d] }), `buy a cap at ${o.strike} on ${o.notional} USDG units`)];
  }

  /** A limit order: lock (or earn) only when the rate reaches `limitRate`. */
  async prepareOrder(o: OrderInput): Promise<Tx[]> {
    const orders = await this.need("orders");
    const hold = (o.kind === 1 ? o.notional : o.margin + o.maxFee) + o.tip;
    const order = { owner: o.wallet, kind: o.kind, payFixed: o.payFixed, linkLoan: o.linkLoan ?? false, autoRoll: o.autoRoll ?? false, expiry: Number(o.expiry), pool: o.pool, notional: o.notional, margin: o.margin, maxFee: o.maxFee, limitRate: o.limitRate, rollLimit: o.rollLimit ?? 0n, lossLimit: o.lossLimit ?? 0n, tip: o.tip };
    return [...(await this.approvals(o.wallet, orders, hold)), this.tx(orders, encodeFunctionData({ abi: ImperionOrdersAbi, functionName: "place", args: [order] }), `limit order at ${o.limitRate}`)];
  }

  async prepareCancelOrder(id: bigint) {
    return [this.tx(await this.need("orders"), encodeFunctionData({ abi: ImperionOrdersAbi, functionName: "cancel", args: [id] }), `cancel order ${id}`)];
  }

  /** Close a swap at the market (an earn position's early exit). `limitRate`: the worst unwind rate accepted. */
  async prepareClose(id: bigint, limitRate: bigint, to: `0x${string}`) {
    return [this.tx(await this.need("swaps"), encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "close", args: [id, limitRate, to] }), `close swap ${id}`)];
  }

  async prepareSettle(id: bigint) {
    return [this.tx(await this.need("swaps"), encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "settle", args: [id] }), `settle swap ${id}`)];
  }

  async prepareAddMargin(id: bigint, amount: bigint, wallet: `0x${string}`, token: `0x${string}` = USDG) {
    const swaps = await this.need("swaps");
    return [...(await this.approvals(wallet, swaps, amount, token)), this.tx(swaps, encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "addMargin", args: [id, token, amount] }), `add margin to swap ${id}`)];
  }

  async prepareWithdrawMargin(id: bigint, amount: bigint, to: `0x${string}`, token: `0x${string}` = USDG) {
    return [this.tx(await this.need("swaps"), encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "withdrawMargin", args: [id, token, amount, to] }), `take margin out of swap ${id}`)];
  }

  /** Auto-renew on or off, the worst renewal rate (0: any) and the loss limit. */
  async prepareSettings(id: bigint, autoRoll: boolean, rollLimit: bigint, lossLimit: bigint) {
    return [this.tx(await this.need("swaps"), encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "setSettings", args: [id, autoRoll, rollLimit, lossLimit] }), `settings of swap ${id}`)];
  }

  /** Claim what settlements, stops and liquidations credited (USDG, or a stock token). */
  async prepareClaim(to: `0x${string}`, token?: `0x${string}`) {
    const swaps = await this.need("swaps");
    const data = token ? encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "claimToken", args: [token, to] }) : encodeFunctionData({ abi: ImperionSwapsAbi, functionName: "claim", args: [to] });
    return [this.tx(swaps, data, "claim")];
  }

  async prepareClaimCap(to: `0x${string}`) {
    return [this.tx(await this.need("caps"), encodeFunctionData({ abi: ImperionCapsAbi, functionName: "claim", args: [to] }), "claim cap payouts")];
  }

  async prepareVaultDeposit(vault: `0x${string}`, amount: bigint, wallet: `0x${string}`) {
    return [...(await this.approvals(wallet, vault, amount)), this.tx(vault, encodeFunctionData({ abi: ImperionVaultAbi, functionName: "deposit", args: [amount, wallet] }), `deposit ${amount} USDG units`)];
  }

  async prepareVaultRedeem(vault: `0x${string}`, shares: bigint, wallet: `0x${string}`) {
    return [this.tx(vault, encodeFunctionData({ abi: ImperionVaultAbi, functionName: "redeem", args: [shares, wallet, wallet] }), `redeem ${shares} shares`)];
  }
}

export interface SwapInput {
  pool: `0x${string}`;
  payFixed: boolean;
  notional: bigint;
  margin: bigint;
  /** the most fee to approve on top of the margin */
  maxFee: bigint;
  /** the worst fixed rate accepted: the most a payer pays, the least a receiver gets */
  limitRate: bigint;
  wallet: `0x${string}`;
  linkLoan?: boolean;
  autoRoll?: boolean;
  rollLimit?: bigint;
  lossLimit?: bigint;
  deadline?: bigint;
}

export interface OrderInput {
  pool: `0x${string}`;
  kind: 0 | 1;
  payFixed: boolean;
  notional: bigint;
  margin: bigint;
  maxFee: bigint;
  limitRate: bigint;
  tip: bigint;
  expiry: bigint;
  wallet: `0x${string}`;
  linkLoan?: boolean;
  autoRoll?: boolean;
  rollLimit?: bigint;
  lossLimit?: bigint;
}

export interface Board {
  at: number | null;
  block: string | null;
  window: number | null;
  rows: { id: string; collateral: { token: string; symbol: string | null; decimals: number | null }; borrowApr: string; supplyApr: string; avgBorrowApr: string; avgSupplyApr: string; avgReady: boolean; utilization: string; supplied: string; borrowed: string; realized: { day: string | null; week: string | null; month: string | null } }[];
}

export interface HistoryPoint {
  ts: number;
  borrowIndex: string;
  supplyIndex: string;
  rate: string;
  borrowed: string;
  supplied: string;
}

export type Quote = Record<string, unknown> & { available: boolean; reason?: string };
