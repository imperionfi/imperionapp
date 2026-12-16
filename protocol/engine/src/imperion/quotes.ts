// The lock quote: a wallet's loan (or a notional), today's rate, the time-averaged rate, the rate a lock would fix and
// what the term costs either way. Real Morpho figures always; the locked rate only from Imperion's deployed pools.
import { initialMargin, interestFor, readLoans, earnAtEnd, capPrice, DEFAULT_CAP_VOL, CAP_BAND, mulDivDown, WAD, YEAR, type MarketParams } from "imperion-sdk";
import type { PublicClient } from "viem";
import type { RateBoard } from "../board.js";
import { ImperionReader, NotAvailable, revertReason } from "./reader.js";

const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export interface LockQuoteInput {
  market: `0x${string}`;
  term: bigint;
  wallet: `0x${string}` | null;
  notional: bigint | null;
}

export async function lockQuote(client: Pick<PublicClient, "multicall" | "getBlock">, board: RateBoard, reader: ImperionReader, q: LockQuoteInput, params: MarketParams) {
  const row = board.row(q.market);
  const todayApr = row ? BigInt(row.borrowApr) : null;
  const avgApr = row ? BigInt(row.avgBorrowApr) : null;
  let debt: bigint | null = null;
  if (q.wallet) {
    const [l] = await readLoans(client, q.wallet, [{ id: q.market, params }]);
    debt = l?.debt ?? 0n;
  }
  const notional = q.notional ?? debt ?? 0n;
  const out: Record<string, unknown> = {
    market: q.market,
    term: Number(q.term),
    wallet: q.wallet,
    debt,
    notional,
    todayApr,
    avgApr,
    costAtToday: todayApr === null ? null : interestFor(notional, todayApr, q.term),
    initialMargin: initialMargin(notional, q.term),
  };
  if (notional === 0n) return json({ ...out, available: false, reason: q.wallet ? "this wallet has no loan on this market" : "give a wallet or a notional" });
  try {
    const r = (await reader.lockQuote(q.market, q.term, q.wallet, q.notional ?? 0n)) as { lockedRate: bigint; fee: bigint; lockedCost: bigint; initialMargin: bigint; pool: string };
    return json({ ...out, available: true, pool: r.pool, lockedRate: r.lockedRate, fee: r.fee, lockedCost: r.lockedCost, initialMargin: r.initialMargin, saving: out.costAtToday === null ? null : (out.costAtToday as bigint) - r.lockedCost });
  } catch (e) {
    return json({ ...out, available: false, reason: e instanceof NotAvailable ? e.message : revertReason(e) });
  }
}

export interface CapQuoteInput {
  market: `0x${string}`;
  term: bigint;
  notional: bigint;
  strike: bigint;
}

/** A cap's premium, its most possible payout and what it would pay if Morpho's average for the term came in at a few
 *  levels. From the deployed caps contract; before that `available: false` with the same arithmetic on the board's
 *  average rate as `model`, labelled as such. */
export async function capQuote(board: RateBoard, reader: ImperionReader, q: CapQuoteInput) {
  const row = board.row(q.market);
  const avgApr = row ? BigInt(row.avgBorrowApr) : null;
  const scenarios = (forward: bigint) =>
    [forward, q.strike, q.strike + 5n * 10n ** 16n, q.strike + CAP_BAND].map((avg) => {
      const above = avg > q.strike ? (avg - q.strike > CAP_BAND ? CAP_BAND : avg - q.strike) : 0n;
      return { averageRate: avg, payout: mulDivDown(q.notional, above * q.term, WAD * YEAR) };
    });
  const out: Record<string, unknown> = { market: q.market, term: Number(q.term), notional: q.notional, strike: q.strike, band: CAP_BAND, todayApr: row ? BigInt(row.borrowApr) : null, avgApr };
  try {
    const r = await reader.capQuote(q.market, q.term, q.notional, q.strike);
    return json({ ...out, available: true, pool: reader.pool(q.market, "borrow", q.term), forward: r.forward, vol: r.vol, premiumRate: r.premiumRate, premium: r.premium, fee: r.fee, cost: r.premium! + r.fee!, maxPayout: r.maxPayout, scenarios: scenarios(r.forward!) });
  } catch (e) {
    const model = avgApr === null ? null : { forward: avgApr, vol: DEFAULT_CAP_VOL, ...capPrice(q.notional, avgApr, q.strike, DEFAULT_CAP_VOL, q.term), note: "the cap contract's formula on the time-averaged rate, before any pool trades; not a price anyone can buy at" };
    return json({ ...out, available: false, reason: e instanceof NotAvailable ? e.message : revertReason(e), model, scenarios: scenarios(avgApr ?? q.strike) });
  }
}

/** Earning a fixed rate on `amount` USDG: what goes into Morpho, the fixed rate and the exact amount at the end. */
export async function earnQuote(board: RateBoard, reader: ImperionReader, market: `0x${string}`, term: bigint, amount: bigint) {
  const row = board.row(market);
  const out: Record<string, unknown> = { market, term: Number(term), amount, todaySupplyApr: row ? BigInt(row.supplyApr) : null, avgSupplyApr: row ? BigInt(row.avgSupplyApr) : null };
  if (row) out.atTodayRate = amount + interestFor(amount, BigInt(row.supplyApr), term);
  try {
    const r = await reader.earnQuote(market, term, amount);
    return json({ ...out, available: true, pool: r.pool, fee: r.fee, deposit: r.deposit, fixedRate: r.fixedRate, atEnd: r.atEnd });
  } catch (e) {
    const avg = row ? BigInt(row.avgSupplyApr) : null;
    const model = avg === null ? null : { fixedRate: avg, atEnd: earnAtEnd(amount, avg, term), note: "the time-averaged supply rate before any pool trades and before the fee; not a rate anyone can lock" };
    return json({ ...out, available: false, reason: e instanceof NotAvailable ? e.message : revertReason(e), model });
  }
}
