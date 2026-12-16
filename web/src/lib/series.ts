// Turning the engine's history into what a chart draws. Floats are fine here: these numbers are only ever drawn.
import type { HistoryPoint } from "./types";

export interface RatePoint {
  ts: number;
  /** the rate Morpho charged between the previous point and this one, in percent a year */
  apr: number;
}

const YEAR = 31_536_000;

/** The realized borrow rate between consecutive history points: (i1 - i0) / i0 * year / (t1 - t0). */
export function realizedSeries(points: HistoryPoint[], side: "borrow" | "supply" = "borrow"): RatePoint[] {
  const out: RatePoint[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const dt = b.ts - a.ts;
    if (dt <= 0) continue;
    try {
      const i0 = BigInt(side === "borrow" ? a.borrowIndex : a.supplyIndex);
      const i1 = BigInt(side === "borrow" ? b.borrowIndex : b.supplyIndex);
      if (i0 <= 0n) continue;
      const growth = Number(((i1 - i0) * 10n ** 15n) / i0) / 1e15;
      out.push({ ts: b.ts, apr: Math.max(0, (growth * YEAR * 100) / dt) });
    } catch {}
  }
  return out;
}

export const wadToPct = (wad: string | null | undefined): number | null => {
  if (!wad) return null;
  try {
    return Number(BigInt(wad) / 10n ** 12n) / 1e4;
  } catch {
    return null;
  }
};

export interface Frame {
  lo: number;
  hi: number;
}

/** A vertical frame with a little air above and below the values. */
export function frame(values: number[], extra: number[] = []): Frame {
  const all = [...values, ...extra].filter((v) => Number.isFinite(v));
  if (!all.length) return { lo: 0, hi: 1 };
  const min = Math.min(...all);
  const max = Math.max(...all);
  const pad = Math.max((max - min) * 0.14, 0.05);
  return { lo: Math.max(0, min - pad), hi: max + pad };
}

/** An SVG path across a 1000 x `h` box. */
export function linePath(values: number[], f: Frame, h = 200): string {
  if (values.length < 2) return "";
  const span = f.hi - f.lo || 1;
  return values.map((v, i) => `${i ? "L" : "M"}${((i / (values.length - 1)) * 1000).toFixed(1)} ${(h - ((v - f.lo) / span) * h).toFixed(1)}`).join(" ");
}

export const yOf = (v: number, f: Frame, h = 200) => h - ((v - f.lo) / (f.hi - f.lo || 1)) * h;
