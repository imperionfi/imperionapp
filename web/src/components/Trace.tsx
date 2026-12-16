import { frame, linePath, yOf } from "@/lib/series";

/** A floating rate drawn as a thin line, with an optional straight line across it (a fixed rate) and its tag. */
export function Trace({ values, fix, tag, height }: { values: number[]; fix?: number | null; tag?: string; height?: number }) {
  const f = frame(values, fix === null || fix === undefined ? [] : [fix]);
  const d = linePath(values, f);
  if (!d) return null;
  const y = fix === null || fix === undefined ? null : yOf(fix, f);
  // the tag sits on the side of the line the trace is not on, where the two meet at the right edge
  const ends = Math.max(...values.slice(-12));
  return (
    <div className="plot" style={height ? { height } : undefined}>
      <svg className="wipe" viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
        <path className="t-float" d={d} />
        {y !== null ? <path className="t-fix" d={`M0 ${y.toFixed(1)} L1000 ${y.toFixed(1)}`} /> : null}
      </svg>
      {y !== null && tag ? <span className={ends > fix! ? "trace-tag under" : "trace-tag"} style={{ top: `${(y / 200) * 100}%` }}>{tag}</span> : null}
    </div>
  );
}
