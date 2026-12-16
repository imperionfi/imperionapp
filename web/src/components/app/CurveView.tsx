"use client";
import Link from "next/link";
import { useState } from "react";
import { useLive } from "@/components/Live";
import { Empty, SecHead } from "@/components/PageHead";
import { useEngine } from "@/lib/client";
import { marketName, pct } from "@/lib/format";
import { NOT_LIVE, TERM_DAYS } from "@/lib/routes";
import type { Curve } from "@/lib/types";
import { MarketSelect } from "./Fields";

/** One market's curve: the 6 hour average every pool is centred on, the four terms on both sides, and what the
 *  market actually charged looking back. */
export function CurveView({ initialMarket, initial }: { initialMarket: string | null; initial: Curve | null }) {
  const { board } = useLive();
  const [picked, setPicked] = useState(initialMarket);
  const row = board.rows.find((r) => r.id === picked) ?? board.rows[0] ?? null;
  const market = row?.id ?? "";
  const seeded = initial && initial.market === market ? initial : null;
  const read = useEngine<Curve>(market ? `/curve?market=${market}` : null, 30_000);
  const curve = read.data ?? seeded;

  if (!row) {
    return (
      <Empty label="Curve" title="The rate board is not answering right now.">
        <p>The curve is drawn on the live Morpho markets. It returns as soon as the engine does.</p>
      </Empty>
    );
  }
  const live = !!curve?.deployed;
  return (
    <>
      <div className="desk">
        <div className="form">
          <span className="mono hd2">The market</span>
          <MarketSelect value={market} onChange={setPicked} />
          <p className="act-why">Each market has its own curve: eight pools, one for each term on the borrow side and on the supply side. <Link className="lnk" href={`/markets/${market}`}>Open this market</Link></p>
        </div>
        <div className="quote">
          <span className="mono hd2">{marketName(row.collateral.symbol)}, the centre of the curve</span>
          <div className="ledger">
            <div className="row"><span>6 hour average, borrow</span><span>{pct(curve?.average.borrow ?? row.avgBorrowApr)}</span></div>
            <div className="row"><span>6 hour average, supply</span><span>{pct(curve?.average.supply ?? row.avgSupplyApr)}</span></div>
            <div className="row"><span>Borrow rate now</span><span>{pct(row.borrowApr)}</span></div>
            <div className="row"><span>Supply rate now</span><span>{pct(row.supplyApr)}</span></div>
          </div>
        </div>
      </div>

      <section className="sec">
        <SecHead title="Looking ahead" side={live ? "Live from the pools" : "Opens with the pools"} />
        {live ? (
          <div className="tbl-w">
            <table className="tbl" id="curve">
              <thead><tr><th>Term</th><th>Fixed rate to borrow</th><th>Fixed rate to lend</th></tr></thead>
              <tbody>
                {TERM_DAYS.map((d) => {
                  const t = curve?.terms.find((x) => x.days === d);
                  return (
                    <tr key={d}>
                      <td className="nm">{d} days</td>
                      <td className={t?.borrow?.ready ? "big" : "mu"}>{t?.borrow?.ready ? pct(t.borrow.rate) : NOT_LIVE}</td>
                      <td className={t?.supply?.ready ? "big" : "mu"}>{t?.supply?.ready ? pct(t.supply.rate) : NOT_LIVE}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="tbl-n">The expected rate for each term is its pool&apos;s own price: the 6 hour average, moved by what fixed-rate traders are doing. The same number is published on chain by a rate feed for each pool, in the shape other contracts already read.</p>
          </div>
        ) : (
          <Empty label="Fixed rates" title="No fixed rates yet. Each term takes its price from its own pool, and the pools open when the contracts are live.">
            <p>Once they do, this is a table of four terms and two sides: the fixed rate to borrow and the fixed rate to lend for 7, 30, 90 and 180 days. The same numbers are published on chain by a rate feed for each pool, in the shape other contracts already read.</p>
          </Empty>
        )}
      </section>

      <section className="sec">
        <SecHead title="Looking back" side="What borrowers paid" />
        <div className="ans eq">
          <div><span className="mono">Past day</span><div className="v">{row.realized.day ? pct(row.realized.day) : "n/a"}</div><p className="s">The borrow index&apos;s growth over the last day, per annum.</p></div>
          <div><span className="mono">Past week</span><div className="v">{row.realized.week ? pct(row.realized.week) : "n/a"}</div><p className="s">A 7 day lock taken a week ago is measured against this.</p></div>
          <div><span className="mono">Past month</span><div className="v">{row.realized.month ? pct(row.realized.month) : "n/a"}</div><p className="s">{row.realized.month ? "A 30 day lock taken a month ago is measured against this." : "This market has not been lending for a month yet."}</p></div>
        </div>
      </section>
    </>
  );
}
