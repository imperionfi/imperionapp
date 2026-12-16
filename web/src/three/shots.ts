/**
 * Where the figure stands at each moment of the scroll.
 * x, y: the point of the still (in thousands of its pixels, from its top left) that sits mid-screen.
 * h: how much of the still's height fills the screen. yaw, pitch in radians. ground: studio grey, 0..255.
 */
export type Pose = "veil" | "gaze" | "clasp" | "open" | "stand";
/** Which body stands between the wings in each shot. `veil` is the first still, hand over the face. */
export const POSE: Record<string, Pose> = { hero: "veil", turn: "veil", crown: "gaze", hand: "clasp", wing: "clasp", call: "open", final: "stand" };
export type Shot = { x: number; y: number; h: number; yaw: number; pitch: number; ground: number };

const wide: Record<string, Shot> = {
  hero: { x: 1.31, y: 0.69, h: 1.88, yaw: 0, pitch: 0, ground: 217 },
  turn: { x: 0.98, y: 0.86, h: 1.5, yaw: 0.42, pitch: 0.02, ground: 190 },
  crown: { x: 1.52, y: 0.64, h: 1.04, yaw: 0.1, pitch: 0.07, ground: 172 },
  hand: { x: 0.98, y: 0.84, h: 1.4, yaw: -0.14, pitch: -0.01, ground: 182 },
  wing: { x: 1.84, y: 0.8, h: 1.56, yaw: -0.46, pitch: 0.03, ground: 164 },
  call: { x: 0.62, y: 0.78, h: 1.72, yaw: -0.14, pitch: 0, ground: 166 },
  final: { x: 0.9, y: 0.74, h: 1.76, yaw: 0.16, pitch: 0, ground: 200 },
};
const tall: Record<string, Shot> = {
  hero: { x: 1.31, y: 0.52, h: 2.22, yaw: 0, pitch: 0, ground: 217 },
  turn: { x: 1.02, y: 0.62, h: 1.98, yaw: 0.4, pitch: 0.02, ground: 190 },
  crown: { x: 1.27, y: 0.72, h: 1.46, yaw: 0.16, pitch: 0.08, ground: 172 },
  hand: { x: 1.34, y: 0.84, h: 1.6, yaw: -0.22, pitch: -0.03, ground: 180 },
  wing: { x: 1.82, y: 0.8, h: 1.64, yaw: -0.44, pitch: 0.04, ground: 164 },
  call: { x: 1.3, y: 0.27, h: 2.72, yaw: -0.2, pitch: 0, ground: 166 },
  final: { x: 1.3, y: 0.1, h: 3.04, yaw: 0.16, pitch: 0, ground: 200 },
};

const KEYS = ["x", "y", "h", "yaw", "pitch", "ground"] as const;
const ease = (t: number) => t * t * (3 - 2 * t);

/** The shot for this scroll position: exact while a section sits mid-screen, blended between two of them. */
export function shotAt(marks: HTMLElement[], aspect: number, out: Shot): Pose | null {
  const set = aspect < 0.95 ? tall : wide;
  const mid = innerHeight / 2;
  let prev: { s: Shot; d: number; p: Pose } | null = null;
  let next: { s: Shot; d: number; p: Pose } | null = null;
  let seen = false;
  for (const el of marks) {
    const r = el.getBoundingClientRect();
    if (r.bottom > 0 && r.top < innerHeight) seen = true;
    const s = set[el.dataset.shot!]!;
    const p = POSE[el.dataset.shot!]!;
    const d = r.top + r.height / 2 - mid;
    if (d <= 0) prev = { s, d: -d, p };
    else if (!next) next = { s, d, p };
  }
  const a = prev?.s ?? next!.s;
  const b = next?.s ?? a;
  const t = prev && next ? ease(prev.d / (prev.d + next.d)) : 0;
  for (const k of KEYS) out[k] = a[k] + (b[k] - a[k]) * t;
  return seen ? (prev && (!next || prev.d < next.d) ? prev.p : next!.p) : null;
}
