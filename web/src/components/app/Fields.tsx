"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { useLive } from "@/components/Live";
import { marketName, rate } from "@/lib/format";
import { TERM_DAYS } from "@/lib/routes";

export function Field({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="mono">{label}</span>
      <span className="in">{children}</span>
      {help ? <span className="help">{help}</span> : null}
    </label>
  );
}

/** Field with several controls inside: a group, not a label (a label would hand every click to its first control). */
export function Group({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="field" role="group" aria-label={label}>
      <span className="mono">{label}</span>
      <div className="in">{children}</div>
      {help ? <span className="help">{help}</span> : null}
    </div>
  );
}

/** Every market on the rate board, largest first. `side` picks which live rate is shown beside the name. */
export function MarketSelect({ value, onChange, side = "borrow" }: { value: string; onChange: (id: string) => void; side?: "borrow" | "supply" }) {
  const { board } = useLive();
  return (
    <Field label="Morpho market" help={board.rows.length ? `${board.rows.length} live USDG markets, largest first. The rate beside each is its ${side} rate now.` : "The rate board is not answering right now."}>
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={!board.rows.length} aria-label="Morpho market">
        {board.rows.length ? null : <option value="">No markets to show</option>}
        {board.rows.map((r) => (
          <option key={r.id} value={r.id}>{marketName(r.collateral.symbol)} at {rate(side === "borrow" ? r.borrowApr : r.supplyApr)}%</option>
        ))}
      </select>
      <span className="mono" aria-hidden="true">&darr;</span>
    </Field>
  );
}

export function Terms({ value, onChange, label = "Term" }: { value: number; onChange: (d: number) => void; label?: string }) {
  return (
    <Group label={label}>
      <span className="seg">
        {TERM_DAYS.map((d) => (
          <button key={d} type="button" className={d === value ? "on" : undefined} aria-pressed={d === value} onClick={() => onChange(d)}>{d}<small>days</small></button>
        ))}
      </span>
    </Group>
  );
}

export function Amount({ label, value, onChange, unit = "USDG", help }: { label: string; value: string; onChange: (v: string) => void; unit?: string; help?: ReactNode }) {
  return (
    <Field label={label} help={help}>
      <input inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, "").slice(0, 18))} aria-label={label} />
      <span className="mono">{unit}</span>
    </Field>
  );
}

export function Row({ k, children, off }: { k: string; children: ReactNode; off?: boolean }) {
  return (
    <div className="row"><span>{k}</span><span className={off ? "off" : undefined}>{children}</span></div>
  );
}

/** Shown on a desk whose market has a pool with nothing in it: no rate is made up, and the way to open one is named. */
export function OpensWithLiquidity() {
  return (
    <div className="nr" role="status" data-no-liquidity="">
      <span className="mono">No rate yet</span>
      <p className="nr-t nr-s">Rates open when this market has liquidity. Provide it and earn from every trade.</p>
      <p className="nr-n">A vault takes its pools&apos; fees and cap premiums, and their side of every swap, so it can also lose.</p>
      <span className="nr-o"><Link className="cta pri" href="/liquidity">Provide liquidity <i>&rarr;</i></Link></span>
    </div>
  );
}
