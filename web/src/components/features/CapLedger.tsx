import Link from "next/link";

const CAP = 4.5;
const ROWS = [3.5, 4.5, 6, 9, 14];

/** A cap at 4.5%, against a few averages the term could end on. */
export function CapLedger() {
  return (
    <div className="feature f-logs">
      <h3 className="display">Cap what you pay</h3>
      <ul aria-label="What you pay with a cap at 4.5 percent">
        {ROWS.map((r, i) => (
          <li key={r} data-over={r > CAP || undefined} style={{ "--i": i } as React.CSSProperties}>
            <span>{r.toFixed(1)}% average</span>
            <em>you pay {Math.min(r, CAP).toFixed(1)}%</em>
          </li>
        ))}
      </ul>
      <p>A cap at 4.5%, paid for once. Below it you keep the lower rate. Above it, the cap covers up to 25 points. <Link className="text-link" href="/caps">Price a cap</Link></p>
    </div>
  );
}
