"use client";
import Link from "next/link";
import { useState } from "react";
import { compact, marketName, pct, rate, usdg } from "@/lib/format";
import { TERM_DAYS } from "@/lib/routes";
import { useLive } from "../Live";
import { Arrow } from "../ui/Button";

const LOAN = 25_000_000_000n; // 25,000 USDG
const WAD = 10n ** 18n;

/** The largest live markets; picking one prices a 25,000 USDG loan on it. */
export function MarketPicker() {
  const { board } = useLive();
  const [id, setId] = useState<string | null>(null);
  const [days, setDays] = useState<number>(30);
  const rows = board.rows.slice(0, 6);
  const row = rows.find((r) => r.id === id) ?? rows[0];
  if (!row) return <p className="picker-empty">The rate board is not answering right now. It returns as soon as the engine does, and nothing is shown in its place.</p>;
  const interest = (LOAN * BigInt(row.borrowApr) * BigInt(days)) / (WAD * 365n);
  return (
    <div className="picker" data-rise-group>
      <ul className="city-list" aria-label="Markets" data-rise>
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" aria-pressed={r.id === row.id} onClick={() => setId(r.id)}>
              <span className="display">{r.collateral.symbol}</span>
              {rows.some((o) => o !== r && o.collateral.symbol === r.collateral.symbol) ? <small>{r.id.slice(0, 8)}</small> : null}
              <span>{rate(r.borrowApr)}%</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="client" data-link="on" data-rise>
        <div className="client-aura" aria-hidden />
        <p className="client-state">{marketName(row.collateral.symbol)}</p>
        <p className="display client-city" key={row.id}>{pct(row.borrowApr)}</p>
        <dl>
          <div><dt>6 hour average</dt><dd>{row.avgReady ? pct(row.avgBorrowApr) : "Not ready"}</dd></div>
          <div><dt>Out on loan</dt><dd>${compact(row.borrowed)}</dd></div>
          <div><dt>25,000 for {days} days, if it never moved</dt><dd>{usdg(interest)} USDG</dd></div>
        </dl>
        <div className="segmented" role="group" aria-label="Term">
          {TERM_DAYS.map((t) => <button key={t} type="button" aria-pressed={t === days} onClick={() => setDays(t)}>{t} days</button>)}
        </div>
        <Link className="btn" data-tone="solid" href={`/lock?market=${row.id}`}><span>Take it to the lock desk</span><Arrow /></Link>
      </div>
    </div>
  );
}
