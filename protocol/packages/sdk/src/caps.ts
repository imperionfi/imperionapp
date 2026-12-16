// The price of a rate cap, computed exactly as ImperionCaps computes it on chain (CapMath): a call spread on the term's
// average rate in the normal model, around the pool's fixed rate for the term. Integer arithmetic, the same steps.
import { WAD, YEAR, mulDivUp, mulDivDown } from "./morpho.js";

/** The most a cap pays above its strike, per year. */
export const CAP_BAND = 25n * 10n ** 16n;
export const DEFAULT_CAP_VOL = 10n ** 17n;
const LN2 = 693147180559945309n;
const INV_SQRT_2PI = 398942280401432678n;

export function sqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

export function expNeg(x: bigint): bigint {
  if (x <= 0n) return WAD;
  if (x > 41n * WAD) return 0n;
  const k = x / LN2;
  const r = x - k * LN2;
  let term = WAD;
  let sum = WAD;
  for (let i = 1n; i <= 20n; i++) {
    term = (term * -r) / (i * WAD);
    sum += term;
    if (term === 0n) break;
  }
  return sum >> k;
}

export const pdf = (d: bigint) => (INV_SQRT_2PI * expNeg((d * d) / (2n * WAD))) / WAD;

export function cdf(d: bigint): bigint {
  const a = d < 0n ? -d : d;
  const t = (WAD * WAD) / (WAD + (231641900000000000n * a) / WAD);
  let poly = 1330274429000000000n;
  poly = (poly * t) / WAD - 1821255978000000000n;
  poly = (poly * t) / WAD + 1781477937000000000n;
  poly = (poly * t) / WAD - 356563782000000000n;
  poly = (poly * t) / WAD + 319381530000000000n;
  poly = (poly * t) / WAD;
  const tail = (pdf(a) * poly) / WAD;
  return d >= 0n ? WAD - tail : tail;
}

export function callOnAverage(f: bigint, k: bigint, s: bigint): bigint {
  if (s <= 0n) return f > k ? f - k : 0n;
  const d = ((f - k) * WAD) / s;
  const v = ((f - k) * cdf(d)) / WAD + (s * pdf(d)) / WAD;
  return v > 0n ? v : 0n;
}

/** The spread of the term's average rate: vol * sqrt(term / (3 * 365 days)). */
export const averageSpread = (vol: bigint, term: bigint) => mulDivDown(vol, sqrt(mulDivDown(term, 10n ** 36n, 3n * YEAR)), WAD);

/** A cap's price as a yearly rate (WAD): the call spread between the strike and strike + band. */
export function capRate(forward: bigint, strike: bigint, vol: bigint, term: bigint, band = CAP_BAND): bigint {
  const s = averageSpread(vol, term);
  const a = callOnAverage(forward, strike, s);
  const b = callOnAverage(forward, strike + band, s);
  return a > b ? a - b : 0n;
}

export interface CapPrice {
  premiumRate: bigint;
  premium: bigint;
  maxPayout: bigint;
}

/** The premium (rounded up) and the most the cap can pay, for a notional over a term. The pool's fee comes on top. */
export function capPrice(notional: bigint, forward: bigint, strike: bigint, vol: bigint, term: bigint): CapPrice {
  const premiumRate = capRate(forward, strike, vol, term);
  return { premiumRate, premium: mulDivUp(notional, premiumRate * term, WAD * YEAR), maxPayout: mulDivUp(notional, CAP_BAND * term, WAD * YEAR) };
}

/** What a cap pays for index growth from i0 to i1 over dt seconds: interest above the strike, at most the band. */
export function capPayout(notional: bigint, strike: bigint, i0: bigint, i1: bigint, dt: bigint, reserve: bigint): bigint {
  const growth = i1 > i0 ? mulDivDown(notional, i1 - i0, i0) : 0n;
  const atStrike = mulDivUp(notional, strike * dt, WAD * YEAR);
  let p = growth > atStrike ? growth - atStrike : 0n;
  const most = mulDivDown(notional, CAP_BAND * dt, WAD * YEAR);
  if (p > most) p = most;
  if (p > reserve) p = reserve;
  return p;
}
