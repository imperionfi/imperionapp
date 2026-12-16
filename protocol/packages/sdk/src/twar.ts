// The time-averaged rate, computed the way RateOracle computes it on chain: the growth of an index since the newest
// observation at least `window` seconds old (or the oldest one there is), as a simple yearly rate. One large borrow
// lifts the spot rate at once but this only by what it really cost over the time it was held.
import { realizedRate } from "./morpho.js";

export interface IndexObservation {
  /** unix seconds */
  t: bigint;
  index: bigint;
}

export interface TimeAveraged {
  /** per year, WAD */
  apr: bigint;
  /** seconds the average covers */
  span: bigint;
  /** covers at least a quarter of the window; Imperion quotes nothing on an average that is not ready */
  ready: boolean;
}

export const DEFAULT_WINDOW = 6n * 3600n;

/** `obs` sorted oldest first. */
export function timeAveragedRate(obs: IndexObservation[], now: bigint, indexNow: bigint, window: bigint = DEFAULT_WINDOW): TimeAveraged {
  if (obs.length === 0) return { apr: 0n, span: 0n, ready: false };
  const target = now - window;
  let pick = obs[0]!;
  if (pick.t <= target) {
    let lo = 0;
    let hi = obs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (obs[mid]!.t <= target) lo = mid;
      else hi = mid - 1;
    }
    pick = obs[lo]!;
  }
  const span = now - pick.t;
  if (span <= 0n) return { apr: 0n, span: 0n, ready: false };
  return { apr: realizedRate(pick.index, indexNow, span), span, ready: span >= window / 4n };
}
