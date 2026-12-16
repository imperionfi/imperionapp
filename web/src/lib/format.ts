// Every number on the site goes through here. Amounts arrive as decimal strings of raw units and stay in integers;
// nothing is pushed through floating point for arithmetic.

const big = (v: bigint | string | null | undefined): bigint | null => {
  if (v === null || v === undefined || v === "") return null;
  try {
    return typeof v === "bigint" ? v : BigInt(v);
  } catch {
    return null;
  }
};

function group(whole: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Raw units as a decimal with `dp` places, rounded half up, with thousands separators. */
export function fixed(raw: bigint | string | null | undefined, decimals: number, dp = 2): string {
  const v = big(raw);
  if (v === null) return "n/a";
  const neg = v < 0n;
  const a = neg ? -v : v;
  const cut = 10n ** BigInt(Math.max(0, decimals - dp));
  const r = (a + cut / 2n) / cut;
  const s = r.toString().padStart(dp + 1, "0");
  const whole = s.slice(0, s.length - dp);
  return (neg && r > 0n ? "-" : "") + group(whole) + (dp ? "." + s.slice(s.length - dp) : "");
}

/** Whether a quote was refused because the pool behind it holds no liquidity (the pools' `NoLiquidity` error). */
export const noLiquidity = (reason: string | undefined | null): boolean => /NoLiquidity|0xc301e07e/.test(reason ?? "");

/** The same, rounded down: for filling a field with the most of something, which must never round past it. */
export function floored(raw: bigint, decimals: number, dp = 2): string {
  const cut = 10n ** BigInt(Math.max(0, decimals - dp));
  return fixed((raw / cut) * cut, decimals, dp);
}

/** USDG raw units (6 decimals) as "1,234.56". */
export const usdg = (raw: bigint | string | null | undefined, dp = 2) => fixed(raw, 6, dp);

/** A yearly WAD rate as a percent number without the sign: "4.25". */
export const rate = (wad: bigint | string | null | undefined, dp = 2) => fixed(wad, 16, dp);

/** The same with the sign: "4.25%". "n/a" stays as it is. */
export const pct = (wad: bigint | string | null | undefined, dp = 2) => {
  const r = rate(wad, dp);
  return r === "n/a" ? r : r + "%";
};

/** USDG raw units in short form: "398.0M", "12.4K". */
export function compact(raw: bigint | string | null | undefined): string {
  const v = big(raw);
  if (v === null) return "n/a";
  const whole = v / 1_000_000n;
  if (whole >= 1_000_000_000n) return fixed(v, 15, 2) + "B";
  if (whole >= 1_000_000n) return fixed(v, 12, 1) + "M";
  if (whole >= 10_000n) return fixed(v, 9, 1) + "K";
  return fixed(v, 6, 0);
}

/** A decimal typed by a person ("25,000.5") as raw units, or null when it is not a number. */
export function parseAmount(text: string, decimals = 6): bigint | null {
  const t = text.replace(/[,\s]/g, "");
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [w = "0", f = ""] = t.split(".");
  if (w.length > 15) return null;
  return BigInt((w || "0") + f.slice(0, decimals).padEnd(decimals, "0"));
}

/** A percent typed by a person ("5.25") as a WAD yearly rate. */
export const parsePct = (text: string) => parseAmount(text.replace(/%$/, ""), 16);

export function shortAddr(a: string | null | undefined, lead = 6, tail = 4): string {
  if (!a) return "n/a";
  return a.length <= lead + tail + 3 ? a : a.slice(0, lead) + "..." + a.slice(-tail);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Dates are written in UTC so the server and the browser print the same text. */
export function dateLong(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function dateShort(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]!.slice(0, 3)} ${d.getUTCFullYear()}`;
}

export function dateTime(ts: number): string {
  const d = new Date(ts * 1000);
  return `${dateShort(ts)}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

export function duration(sec: number): string {
  const m = Math.max(0, Math.round(sec / 60));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(mm).padStart(2, "0")}m`;
  return `${mm}m`;
}

export function ago(ts: number | null | undefined, now: number): string {
  if (!ts) return "never";
  const s = Math.max(0, now - ts);
  if (s < 60) return `${s}s ago`;
  return duration(s) + " ago";
}

export const num = (n: number | string | bigint | null | undefined) => (n === null || n === undefined ? "n/a" : group(String(n)));

/** A market's name on the site: its collateral against USDG. */
export const marketName = (symbol: string | null | undefined) => `${symbol || "Unnamed"} / USDG`;

/** What the engine's reason means in plain words. */
export function plainReason(reason: string | undefined | null): string {
  const r = reason || "";
  if (/not deployed/i.test(r)) return "Opens when the contracts are live";
  if (/MarketNotOk\(2\)/.test(r)) return "This market is halted for new positions";
  if (/MarketNotOk\(3\)/.test(r)) return "Morpho's rate model is not answering for this market";
  if (/MarketNotOk\(4\)/.test(r)) return "The average rate for this market is not ready yet";
  if (/MarketNotOk/.test(r)) return "This market is not taking new positions right now";
  if (/OverCapacity/.test(r)) return "The pool is full at this size";
  if (/NoLiquidity|Inactive|0xc301e07e|0xb063ca0d/.test(r)) return "This pool has no liquidity yet";
  if (/NoPool|0x7477c5ff/.test(r)) return "Imperion has no rate pool for this market yet";
  if (/NotReady|0x9488aaa6/.test(r)) return "The average rate for this market is not ready yet";
  if (/reverted/i.test(r)) return "The rate is not available right now";
  if (/no loan/i.test(r)) return "This wallet has no loan on this market";
  return r ? r.charAt(0).toUpperCase() + r.slice(1) : "Not available right now";
}
