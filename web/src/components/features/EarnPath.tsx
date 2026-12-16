"use client";
import Link from "next/link";
import { useState } from "react";
import { TERM_DAYS } from "@/lib/routes";
import { useTop } from "../Live";

const AMOUNT = 10_000;
/** Where each term sits along the curve from (40,190) to (600,70). */
const T: Record<number, number> = { 7: 0.3, 30: 0.48, 90: 0.7, 180: 1 };
const at = (t: number, a: number, b: number, c: number, d: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;

/** One deposit and the figure at the end of the term, at the market's average right now. */
export function EarnPath() {
  const [days, setDays] = useState(90);
  const top = useTop();
  const apr = top?.avgReady ? Number(BigInt(top.avgSupplyApr) / 10n ** 12n) / 1e6 : null;
  const end = apr === null ? null : AMOUNT * (1 + (apr * days) / 365);
  const x = at(T[days]!, 40, 264, 376, 600);
  const y = at(T[days]!, 190, 190, 70, 70);
  return (
    <div className="feature f-route">
      <div className="f-route-copy">
        <h3 className="display">Earn it, fixed</h3>
        <p>One deposit goes into Morpho and its rate is locked in the same transaction. <Link className="text-link" href="/earn">Open the earn desk</Link></p>
      </div>
      <svg viewBox="0 0 640 240" role="img" aria-label={`10,000 USDG deposited for ${days} days`}>
        <path className="route-path" d="M40 190 C 264 190 376 70 600 70" />
        <g className="route-end"><circle cx="40" cy="190" r="6" /><text x="40" y="222">10,000 USDG today</text></g>
        <g key={days} className="route-node">
          <circle cx={x} cy={y} r="7" />
          <text x={x + (days > 90 ? 6 : -14)} y={y - 22} textAnchor={days > 30 ? "end" : "middle"}>{end === null ? `Day ${days}` : `${end.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDG`}</text>
        </g>
      </svg>
      <div className="f-route-foot">
        <div className="segmented" role="group" aria-label="Term">
          {TERM_DAYS.map((t) => <button key={t} type="button" aria-pressed={t === days} onClick={() => setDays(t)}>{t} days</button>)}
        </div>
        <small>{apr === null ? "The live rate is not answering right now." : `At ${(apr * 100).toFixed(2)}%, the 6 hour average, before the fee. An estimate until a pool quotes it.`}</small>
      </div>
    </div>
  );
}
