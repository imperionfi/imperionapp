// Query parameters, checked: every bad value is a 400 with a sentence, never a guess.
import { TERM_DAYS as SDK_TERM_DAYS } from "imperion-sdk";
import { HttpError } from "../engine.js";

export const isAddr = (s: string | null): s is `0x${string}` => !!s && /^0x[0-9a-fA-F]{40}$/.test(s);
export const isId = (s: string | null): s is `0x${string}` => !!s && /^0x[0-9a-fA-F]{64}$/.test(s);

export function marketParam(u: URL, name = "market"): `0x${string}` {
  const v = u.searchParams.get(name);
  if (!isId(v)) throw new HttpError(400, `${name} is a Morpho market id (0x and 64 hex characters)`);
  return v.toLowerCase() as `0x${string}`;
}

export function walletParam(u: URL, name = "wallet"): `0x${string}` | null {
  const v = u.searchParams.get(name);
  if (v === null || v === "") return null;
  if (!isAddr(v)) throw new HttpError(400, `${name} is an address`);
  return v.toLowerCase() as `0x${string}`;
}

/** An amount in raw units (USDG has 6 decimals): digits only. */
export function amountParam(u: URL, name: string): bigint | null {
  const v = u.searchParams.get(name);
  if (v === null || v === "") return null;
  if (!/^\d{1,30}$/.test(v)) throw new HttpError(400, `${name} is a whole number of raw units (USDG has 6 decimals)`);
  return BigInt(v);
}

/** A rate per year in WAD (1e18 = 100%): digits only. */
export function rateParam(u: URL, name: string): bigint | null {
  const v = u.searchParams.get(name);
  if (v === null || v === "") return null;
  if (!/^\d{1,22}$/.test(v)) throw new HttpError(400, `${name} is a yearly rate in WAD (1e18 = 100%)`);
  return BigInt(v);
}

/** The terms Imperion's pools run, in days: 7, 30, 90 and 180. */
export const TERM_DAYS: readonly number[] = SDK_TERM_DAYS;

/** A term in days: 7, 30, 90 or 180. */
export function termParam(u: URL, name = "term"): bigint {
  const v = u.searchParams.get(name) ?? "30";
  if (!/^\d{1,3}$/.test(v) || !TERM_DAYS.includes(Number(v))) throw new HttpError(400, `${name} is 7, 30, 90 or 180 (days)`);
  return BigInt(v) * 86_400n;
}

export function intParam(u: URL, name: string, def: number, min: number, max: number): number {
  const v = u.searchParams.get(name);
  if (v === null || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${name} is a whole number from ${min} to ${max}`);
  return n;
}
