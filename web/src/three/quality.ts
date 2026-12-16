/** Device tier is picked once; pixel ratio then adapts to measured frame time. */
export function pickTier() {
  const low = matchMedia("(pointer: coarse)").matches || innerWidth < 820 || (navigator.hardwareConcurrency ?? 8) <= 4;
  return { low, maxDpr: low ? 1.75 : 2 };
}
/** Steps the pixel ratio down when frames run long, and back up when there is headroom. */
export class FrameGovernor {
  private acc = 0;
  private n = 0;
  private good = 0;
  private drops = 0;
  constructor(
    public dpr: number,
    private max: number,
  ) {}

  /** Returns a new pixel ratio when it should change, otherwise null. */
  tick(dt: number): number | null {
    if (dt > 0.25) return null; // the tab was hidden
    this.acc += dt;
    if (++this.n < 45) return null;
    const ms = (this.acc / this.n) * 1000;
    this.acc = this.n = 0;
    if (ms > 21 && this.dpr > 0.7) {
      this.good = 0;
      this.drops++;
      return (this.dpr = Math.max(0.7, this.dpr * 0.82));
    }
    if (ms < 17.2 && this.dpr < this.max && this.drops < 3 && ++this.good > 5) {
      this.good = 0;
      return (this.dpr = Math.min(this.max, this.dpr * 1.12));
    }
    return null;
  }
}
