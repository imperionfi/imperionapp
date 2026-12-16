// Practice mode: positions opened with practice USDG against the live Morpho rates, kept in this browser only.
// The arithmetic is the SDK's, the same integers the contracts compute: a swap's floating side is the change of
// Morpho's index since it opened, its fixed side is simple interest, and both run until it is settled. What practice
// mode cannot have before launch is a pool, so its fixed rate is Morpho's 6 hour average at the moment of opening
// (the rate every pool is centred on) and its fee is the pools' starting fee.
import { capPayout, capPrice, DEFAULT_CAP_VOL, feeFor, initialMargin, interestFor, maintenanceMargin, mulDivDown } from "imperion-sdk";
import type { BoardRow } from "./types";

export const START_BALANCE = 25_000_000_000n;
export const FEE_RATE = 2n * 10n ** 15n;
export const MIN_NOTIONAL = 100_000_000n;
const KEY = "imperion-practice-v1";
const YEAR = 31_536_000n;
const WAD = 10n ** 18n;

export type Kind = "lock" | "earn" | "cap";

export interface PracticePosition {
  id: number;
  kind: Kind;
  market: string;
  symbol: string | null;
  days: number;
  /** lock and cap: the loan covered. earn: what went into the deposit, after the fee */
  notional: string;
  /** lock: the fixed rate paid. earn: the fixed rate received. cap: the strike */
  rate: string;
  /** Morpho's borrow index (lock, cap) or supply index (earn) when it opened */
  index0: string;
  openedAt: number;
  maturity: number;
  margin: string;
  fee: string;
  premium: string;
  maxPayout: string;
  status: "open" | "ended";
  endedHow?: "closed" | "settled" | "liquidated";
  endedAt?: number;
  payout?: string;
  result?: string;
}

export interface PracticeState {
  v: 1;
  balance: string;
  nextId: number;
  positions: PracticePosition[];
}

export const fresh = (): PracticeState => ({ v: 1, balance: START_BALANCE.toString(), nextId: 1, positions: [] });

// ---------- the store (localStorage, shared across this browser's tabs) ----------

let raw: string | null | undefined;
let parsed: PracticeState | null = null;
const listeners = new Set<() => void>();

function read(): PracticeState | null {
  let text: string | null = null;
  try {
    text = window.localStorage.getItem(KEY);
  } catch {}
  if (text === raw) return parsed;
  raw = text;
  parsed = null;
  if (text) {
    try {
      const s = JSON.parse(text) as PracticeState;
      if (s && s.v === 1 && typeof s.balance === "string" && Array.isArray(s.positions)) parsed = s;
    } catch {}
  }
  return parsed;
}

export const practiceStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) fn();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(fn);
      window.removeEventListener("storage", onStorage);
    };
  },
  get: read,
  server: (): PracticeState | null => null,
  set(s: PracticeState | null) {
    try {
      if (s) window.localStorage.setItem(KEY, JSON.stringify(s));
      else window.localStorage.removeItem(KEY);
    } catch {
      // storage is off (private window): keep it in memory for this visit
      raw = s ? JSON.stringify(s) : null;
      parsed = s;
    }
    for (const l of listeners) l();
  },
};

// ---------- opening ----------

export interface Ticket {
  ok: boolean;
  why?: string;
  /** what leaves the balance now */
  pay: bigint;
  rate: bigint;
  fee: bigint;
  margin: bigint;
  premium: bigint;
  maxPayout: bigint;
  notional: bigint;
  /** earn: the exact amount at the end */
  atEnd: bigint;
}

const ticket = (o: Partial<Ticket>): Ticket => ({ ok: false, pay: 0n, rate: 0n, fee: 0n, margin: 0n, premium: 0n, maxPayout: 0n, notional: 0n, atEnd: 0n, ...o });

/** What opening would take and fix, from the live row. `amount` is the loan (lock, cap) or the deposit (earn). */
export function price(kind: Kind, row: BoardRow | null, amount: bigint | null, days: number, strike: bigint | null, balance: bigint): Ticket {
  if (!row) return ticket({ why: "The rate board is not answering right now" });
  const term = BigInt(days) * 86_400n;
  const a = amount ?? 0n;
  const fee = feeFor(a, FEE_RATE, term);
  let t: Ticket;
  if (kind === "lock") {
    const margin = initialMargin(a, term);
    t = ticket({ rate: BigInt(row.avgBorrowApr), fee, margin, notional: a, pay: margin + fee });
  } else if (kind === "earn") {
    const deposit = a > fee ? a - fee : 0n;
    const rate = BigInt(row.avgSupplyApr);
    t = ticket({ rate, fee, notional: deposit, pay: a, atEnd: deposit + interestFor(deposit, rate, term) });
  } else {
    const k = strike ?? 0n;
    const p = capPrice(a, BigInt(row.avgBorrowApr), k, DEFAULT_CAP_VOL, term);
    t = ticket({ rate: k, fee, premium: p.premium, maxPayout: p.maxPayout, notional: a, pay: p.premium + fee });
  }
  if (!row.avgReady) return { ...t, why: "This market's 6 hour average is not ready yet" };
  if (a < MIN_NOTIONAL) return { ...t, why: "The smallest position is 100 USDG" };
  if (kind === "cap" && (!strike || strike <= 0n)) return { ...t, why: "Enter the rate to cap at" };
  if (t.pay > balance) return { ...t, why: "That is more than the practice balance" };
  return { ...t, ok: true };
}

export function open(s: PracticeState, kind: Kind, row: BoardRow, t: Ticket, days: number, at: number): PracticeState {
  const p: PracticePosition = {
    id: s.nextId,
    kind,
    market: row.id,
    symbol: row.collateral.symbol,
    days,
    notional: t.notional.toString(),
    rate: t.rate.toString(),
    index0: kind === "earn" ? row.supplyIndex : row.borrowIndex,
    openedAt: at,
    maturity: at + days * 86_400,
    margin: t.margin.toString(),
    fee: t.fee.toString(),
    premium: t.premium.toString(),
    maxPayout: t.maxPayout.toString(),
    status: "open",
  };
  return { ...s, balance: (BigInt(s.balance) - t.pay).toString(), nextId: s.nextId + 1, positions: [p, ...s.positions] };
}

// ---------- valuing ----------

export interface Value {
  /** what Morpho's floating rate has added on the amount since it opened */
  floating: bigint;
  /** the fixed side over the same time */
  fixedLeg: bigint;
  /** the position's own result so far: a lock gains when floating ran above its rate */
  result: bigint;
  /** what it would pay into the balance if it ended now */
  payout: bigint;
  /** the realized floating rate since it opened, per annum */
  realized: bigint;
  matured: boolean;
  /** a lock whose margin no longer covers it */
  under: boolean;
}

/** One open position against the live row, at the board's own time. */
export function value(p: PracticePosition, row: BoardRow, at: number): Value {
  const n = BigInt(p.notional);
  const rate = BigInt(p.rate);
  const i0 = BigInt(p.index0);
  const i1 = BigInt(p.kind === "earn" ? row.supplyIndex : row.borrowIndex);
  const elapsed = BigInt(Math.max(0, at - p.openedAt));
  const left = BigInt(Math.max(0, p.maturity - at));
  const matured = at >= p.maturity;
  const floating = i1 > i0 ? mulDivDown(n, i1 - i0, i0) : 0n;
  const realized = elapsed > 0n ? (floating * WAD * YEAR) / (n * elapsed || 1n) : 0n;

  if (p.kind === "cap") {
    const payout = capPayout(n, rate, i0, i1, elapsed, BigInt(p.maxPayout));
    return { floating, fixedLeg: interestFor(n, rate, elapsed), result: payout - BigInt(p.premium) - BigInt(p.fee), payout, realized, matured, under: false };
  }

  const fixedLeg = interestFor(n, rate, elapsed);
  const payer = p.kind === "lock";
  const result = payer ? floating - fixedLeg : fixedLeg - floating;
  // closing before the end: the time left is valued at the 6 hour average now, less the fee for that time
  const market = BigInt(payer ? row.avgBorrowApr : row.avgSupplyApr);
  const diff = interestFor(n, market > rate ? market - rate : rate - market, left);
  const gain = payer ? market > rate : rate > market;
  const remaining = matured ? 0n : gain ? diff : -diff;
  const closeFee = matured ? 0n : feeFor(n, FEE_RATE, left);
  if (payer) {
    const equity = BigInt(p.margin) + result + remaining - closeFee;
    return { floating, fixedLeg, result, payout: equity > 0n ? equity : 0n, realized, matured, under: !matured && equity < maintenanceMargin(n, left) };
  }
  // a fixed deposit holds the deposit, what Morpho added, and the swap's result: the deposit plus the fixed interest
  const holds = n + floating + result + remaining - closeFee;
  return { floating, fixedLeg, result: fixedLeg, payout: holds > 0n ? holds : 0n, realized, matured, under: false };
}

export function end(s: PracticeState, id: number, v: Value, how: "closed" | "settled" | "liquidated", at: number): PracticeState {
  return {
    ...s,
    balance: (BigInt(s.balance) + v.payout).toString(),
    positions: s.positions.map((p) => (p.id === id && p.status === "open" ? { ...p, status: "ended", endedHow: how, endedAt: at, payout: v.payout.toString(), result: v.result.toString() } : p)),
  };
}

/** What a position took from the balance when it opened. */
export const paidIn = (p: PracticePosition): bigint => (p.kind === "lock" ? BigInt(p.margin) + BigInt(p.fee) : p.kind === "earn" ? BigInt(p.notional) + BigInt(p.fee) : BigInt(p.premium) + BigInt(p.fee));
