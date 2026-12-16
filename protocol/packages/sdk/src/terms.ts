// Imperion's terms, pool ids and the margin rules the swaps contract starts with (the timelock can change them inside
// bounds fixed in the contract; read them from the chain once deployed).
import { encodeAbiParameters, keccak256 } from "viem";
import { WAD, YEAR, mulDivUp, mulDivDown } from "./morpho.js";

export const DAY = 86_400n;
/** The terms Imperion's pools run, in days: 7, 30, 90 and 180 (no pool can run longer than 180). */
export const TERM_DAYS = [7, 30, 90, 180] as const;
export type TermDays = (typeof TERM_DAYS)[number];
/** The same terms in seconds. */
export const TERMS = [7n * DAY, 30n * DAY, 90n * DAY, 180n * DAY] as const;

export const isTermDays = (d: number): d is TermDays => (TERM_DAYS as readonly number[]).includes(d);

/** A term given in days (7) or seconds (604800), checked: one of 7, 30, 90 or 180 days, else a RangeError. */
export function termDays(term: bigint | number): TermDays {
  const n = Number(term);
  const d = n >= 86_400 ? n / 86_400 : n;
  if (!isTermDays(d)) throw new RangeError(`term is 7, 30, 90 or 180 days (got ${String(term)})`);
  return d;
}
export const SIDE = { borrow: 0, supply: 1 } as const;
export type Side = keyof typeof SIDE;

/** A pool's id: keccak256(abi.encode(morphoMarketId, side, term)), as RatePools computes it. */
export function poolId(market: `0x${string}`, side: Side | 0 | 1, term: bigint | number): `0x${string}` {
  const s = typeof side === "number" ? side : SIDE[side];
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint8" }, { type: "uint32" }], [market, s, Number(term)]));
}

export interface MarginRules {
  imBand: bigint;
  mmBand: bigint;
  imFloor: bigint;
  mmFloor: bigint;
}

/** The rules ImperionSwaps is deployed with. */
export const DEFAULT_RULES: MarginRules = { imBand: 10n ** 17n, mmBand: 6n * 10n ** 16n, imFloor: 2n * 10n ** 15n, mmFloor: 10n ** 15n };

/** Initial margin: notional x (band a year over the duration + floor), rounded up as the contract does. */
export function initialMargin(notional: bigint, duration: bigint, r: MarginRules = DEFAULT_RULES): bigint {
  return mulDivUp(notional, r.imBand * duration, WAD * YEAR) + mulDivUp(notional, r.imFloor, WAD);
}

export function maintenanceMargin(notional: bigint, left: bigint, r: MarginRules = DEFAULT_RULES): bigint {
  return mulDivUp(notional, r.mmBand * (left > 0n ? left : 0n), WAD * YEAR) + mulDivUp(notional, r.mmFloor, WAD);
}

/** Interest on `notional` at `apr` (WAD a year) for `duration` seconds, simple, rounded down. */
export const interestFor = (notional: bigint, apr: bigint, duration: bigint) => mulDivDown(notional, apr * duration, WAD * YEAR);

/** A pool's upfront fee: notional x feeRate a year for the duration, rounded up as RatePools does. */
export const feeFor = (notional: bigint, feeRate: bigint, duration: bigint) => mulDivUp(notional, feeRate * duration, WAD * YEAR);

/** What an earn position holds at the end of its term: the deposit plus exactly the fixed interest. */
export const earnAtEnd = (deposit: bigint, fixedRate: bigint, term: bigint) => deposit + interestFor(deposit, fixedRate, term);
