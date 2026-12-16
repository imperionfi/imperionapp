"use client";
import { useState } from "react";
import { useEngine } from "@/lib/client";
import { dateShort, pct, usdg } from "@/lib/format";
import { linePath } from "@/lib/series";
import type { Lookback as LookbackData } from "@/lib/types";
import { Empty, SecHead } from "@/components/PageHead";
import { TERM_DAYS } from "@/lib/routes";

const toNum = (raw: string) => Number(BigInt(raw) / 10_000n) / 100;

/** What locking a million USDG some days ago would have cost against paying Morpho's floating rate since, from
 *  the real history. The term can be fixed by the page (a desk that already has one) or picked here. */
export function Lookback({ market, symbol, days: fixedDays, initial }: { market: string; symbol: string | null; days?: number; initial?: LookbackData | null }) {
  const [own, setOwn] = useState(30);
  const days = fixedDays ?? own;
  const seeded = initial && initial.market === market && initial.days === days ? initial : null;
  const read = useEngine<LookbackData>(market && !seeded ? `/lookback?market=${market}&days=${days}` : null, 120_000);
  const data = seeded ?? read.data;

  let body = null;
  if (!market) body = <Empty label="Lookback" title="Pick a market to look back on." />;
  else if (!data) body = read.failed ? <Empty label="Lookback" title="The history is not answering right now."><p>The figures return as soon as the engine does.</p></Empty> : <Empty label="Lookback" title="Reading the history." />;
  else if (!data.available || !data.path || data.path.length < 2) {
    body = (
      <Empty label="Lookback" title="This market's history is too short to look back on.">
        <p>The lookback needs at least a day of the market&apos;s own history. It returns once the market has been lending that long.</p>
      </Empty>
    );
  } else {
    const floating = data.path.map((p) => toNum(p.floating));
    const locked = data.path.map((p) => toNum(p.locked));
    const f = { lo: 0, hi: Math.max(...floating, ...locked, 1) };
    const saved = BigInt(data.saved ?? "0");
    const pool = data.lockRateSource?.match(/(\d+) day pool/)?.[1];
    body = (
      <>
        {data.partial ? <p className="tbl-n" id="lookback-short">This market&apos;s history starts on {dateShort(data.from ?? 0)}, so these figures cover the {data.coveredDays} days since, not {days}.</p> : null}
        <div className="ans four">
          <div><span className="mono">Lock rate then</span><div className="v">{pct(data.lockRate)}</div><p className="s">{pool ? `Imperion's own ${pool} day pool rate on that day.` : "Morpho's time-averaged rate on that day, the rate Imperion prices against."}</p></div>
          <div><span className="mono">Floating since</span><div className="v">{pct(data.realizedApr)}</div><p className="s">What borrowers on this market actually paid, per annum.</p></div>
          <div><span className="mono">Floating cost</span><div className="v">{usdg(data.floatingCost, 0)}</div><p className="s">USDG of interest on 1,000,000 borrowed since {dateShort(data.from ?? 0)}.</p></div>
          <div><span className="mono">{saved >= 0n ? "The lock saved" : "The lock cost"}</span><div className="v">{usdg(saved < 0n ? -saved : saved, 0)}</div><p className="s">{saved >= 0n ? "USDG less than floating over the same days." : "USDG more than floating. That is the price of knowing the cost on day one."}</p></div>
        </div>
        <figure className="chart">
          <div className="plot">
            <svg viewBox="0 0 1000 200" preserveAspectRatio="none" role="img" aria-label={`Interest paid so far on a floating loan against a locked one over the last ${data.partial ? data.coveredDays : days} days`}>
              <path className="t-float" d={linePath(floating, f)} />
              <path className="t-fix" d={linePath(locked, f)} />
            </svg>
            <span className="yl top">{usdg(BigInt(Math.round(f.hi * 1e6)), 0)} USDG</span>
          </div>
          <div className="trace-labs">
            <div className="keys"><span><i></i>Floating, paid so far</span><span><i className="k2"></i>Locked, paid so far</span></div>
            <span className="mono mute">{dateShort(data.from ?? 0)} &nbsp;&rarr;&nbsp; today</span>
          </div>
        </figure>
      </>
    );
  }

  return (
    <>
      <SecHead title={`Had you locked ${days} days ago`} side={symbol ? `${symbol} market, 1,000,000 USDG` : "1,000,000 USDG"} />
      {fixedDays === undefined ? (
        <div className="tabs" role="group" aria-label="How far to look back">
          {TERM_DAYS.map((d) => (
            <button key={d} className={d === days ? "on" : undefined} aria-pressed={d === days} onClick={() => setOwn(d)}>{d} days ago</button>
          ))}
        </div>
      ) : null}
      {body}
    </>
  );
}
