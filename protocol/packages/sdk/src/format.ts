// Turning exact units into text and text into exact units, without floating point anywhere. A decimal is for reading;
// raw units are for arithmetic.
import { WAD } from "./morpho.js";

/** Raw units to a decimal string with `decimals` places, trailing zeros trimmed. */
export function formatFixed(raw: bigint, decimals: number, maxPlaces = decimals): string {
  const neg = raw < 0n;
  const v = neg ? -raw : raw;
  const unit = 10n ** BigInt(decimals);
  const whole = v / unit;
  let frac = (v % unit).toString().padStart(decimals, "0").slice(0, maxPlaces).replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** A decimal string to raw units, on the digits (never through a float). Refuses more places than `decimals`. */
export function parseFixed(text: string, decimals: number): bigint {
  const t = text.trim();
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(t);
  if (!m) throw new Error(`not a decimal number: ${text}`);
  const frac = m[3] ?? "";
  if (frac.length > decimals) throw new Error(`more than ${decimals} decimal places: ${text}`);
  const v = BigInt(m[2]!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  return m[1] ? -v : v;
}

export const formatUsdg = (raw: bigint, places = 2) => formatFixed(raw, 6, places);
export const parseUsdg = (text: string) => parseFixed(text, 6);

/** A yearly rate in WAD as a percent string: 42500000000000000n -> "4.25%". */
export function formatRate(wad: bigint, places = 2): string {
  return `${formatFixed(wad * 100n, 18, places)}%`;
}

/** A percent string to a WAD rate: "4.25" or "4.25%" -> 42500000000000000n. */
export function parseRate(text: string): bigint {
  return parseFixed(text.replace(/%$/, ""), 16);
}

export const ONE = WAD;
