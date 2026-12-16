import Link from "next/link";
import { notFound } from "next/navigation";
import { Boundary } from "@/components/Boundary";
import { Empty, PageHead, SecHead } from "@/components/PageHead";
import { Trace } from "@/components/Trace";
import { Lookback } from "@/components/app/Lookback";
import { clock, getCurve, getHistory, getLookback, getMarket } from "@/lib/data";
import { compact, dateLong, marketName, num, pct, rate } from "@/lib/format";
import { EXPLORER } from "imperion-sdk";
import { realizedSeries } from "@/lib/series";
import { NOT_LIVE, TERM_DAYS } from "@/lib/routes";

const ID = /^0x[0-9a-f]{64}$/;

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ID.test(id)) return { title: "Market" };
  const m = await getMarket(id);
  return { title: m.body ? `${marketName(m.body.market.collateral.symbol)} rate` : "Market" };
}

export default async function MarketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ID.test(id)) notFound();
  const m = await getMarket(id);
  if (m.status === 404 || m.status === 400) notFound();
  if (!m.body) {
    return (
      <main id="main" className="pg plate">
        <div className="pg-in">
          <PageHead kicker="Market" side="Morpho USDG" title={<>This market is <em>not answering.</em></>}>
            <p className="deck">The engine that reads Morpho did not answer just now. The market&apos;s figures return as soon as it does.</p>
            <div className="ctas"><Link className="cta" href="/markets">Back to the rate board</Link></div>
          </PageHead>
        </div>
      </main>
    );
  }
  const { market, rate: row, history } = m.body;
  const now = clock();
  const [hist, curve, look] = await Promise.all([getHistory(id, now - 91 * 86_400), getCurve(id), getLookback(id, 30)]);
  const series = realizedSeries(hist.points);
  const values = series.map((p) => p.apr);
  const lo = values.length ? Math.min(...values) : null;
  const hi = values.length ? Math.max(...values) : null;
  const sym = market.collateral.symbol;
  const ex = (a: string) => `${EXPLORER}/address/${a}`;

  return (
    <main id="main" className="pg plate">
      <div className="pg-in">
        <PageHead kicker="Market" side={market.live ? "Lending now" : "No borrowers now"} title={<>{sym ?? "Unnamed"} <em>/ USDG</em></>}>
          <p className="deck">A Morpho market on Robinhood Chain that lends USDG against {sym ?? "its collateral"}. {row ? "Its rate floats with every borrow and repayment. These are the figures a lock, a fixed deposit or a cap on it is written against." : "It is not on the rate board right now, so nothing is quoted on it."}</p>
          <div className="ctas"><Link className="cta pri" href={`/lock?market=${id}`}>Lock this rate <i>&rarr;</i></Link><Link className="cta" href={`/earn?market=${id}`}>Earn fixed</Link><Link className="cta" href={`/caps?market=${id}`}>Cap it</Link></div>
        </PageHead>

        <Boundary label="The market's rates">
          {row ? (
            <div className="ans four">
              <div><span className="mono">Borrow rate now</span><div className="v">{pct(row.borrowApr)}</div><p className="s">Per annum. {row.avgReady ? `The 6 hour average is ${pct(row.avgBorrowApr)}.` : "The 6 hour average is not ready yet."}</p></div>
              <div><span className="mono">Supply rate now</span><div className="v">{pct(row.supplyApr)}</div><p className="s">What lenders earn, after Morpho&apos;s fee. The 6 hour average is {pct(row.avgSupplyApr)}.</p></div>
              <div><span className="mono">Out on loan</span><div className="v">${compact(row.borrowed)}</div><p className="s">Of ${compact(row.supplied)} supplied: {rate(row.utilization, 1)}% in use.</p></div>
              <div><span className="mono">Paid, past month</span><div className="v">{row.realized.month ? pct(row.realized.month) : "n/a"}</div><p className="s">{row.realized.week ? `Past week ${pct(row.realized.week)}, past day ${pct(row.realized.day)}.` : "The history does not reach back a week yet."}</p></div>
            </div>
          ) : (
            <Empty label="Rates" title="This market is not on the rate board."><p>The board lists markets that have borrowers and at least 1,000 USDG supplied. This one does not right now.</p></Empty>
          )}
        </Boundary>

        <section className="sec rv">
          <SecHead title="The borrow rate, day by day" side="Last 90 days" />
          <Boundary label="The history">
            {values.length > 1 ? (
              <figure className="chart">
                <div className="plot-w">
                  <Trace values={values} />
                </div>
                <div className="trace-labs">
                  <p className="figcap"><b>History</b>What Morpho charged borrowers each day, per annum: low {lo!.toFixed(2)}%, high {hi!.toFixed(2)}%. Read from Morpho&apos;s own contract, {num(history.accruals)} index readings since {history.from ? dateLong(history.from) : "its first block"}.</p>
                  <span className="mono mute">{dateLong(series[0]!.ts)} &nbsp;&rarr;&nbsp; today</span>
                </div>
              </figure>
            ) : (
              <Empty label="History" title="There is not enough history to draw yet."><p>The chart needs at least two days of the market lending.</p></Empty>
            )}
          </Boundary>
        </section>

        <section className="sec rv">
          <Boundary label="The lookback"><Lookback market={id} symbol={sym} initial={look} /></Boundary>
        </section>

        <section className="sec rv">
          <SecHead title="The curve on this market" side="7, 30, 90 and 180 days" />
          <Boundary label="The curve">
            {curve?.deployed ? (
              <div className="tbl-w">
                <table className="tbl">
                  <thead><tr><th>Term</th><th>Fixed borrow rate</th><th>Fixed supply rate</th></tr></thead>
                  <tbody>
                    <tr><td className="nm">6 hour average<small>What every pool is centred on</small></td><td className="big">{pct(curve?.average.borrow ?? row?.avgBorrowApr)}</td><td className="big">{pct(curve?.average.supply ?? row?.avgSupplyApr)}</td></tr>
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
              </div>
            ) : (
              <Empty label="Fixed rates" title="No fixed rates on this market yet. They open when the contracts are live.">
                <p>Each term will take its price from its own pool, centred on this market&apos;s 6 hour average: {pct(curve?.average.borrow ?? row?.avgBorrowApr)} to borrow and {pct(curve?.average.supply ?? row?.avgSupplyApr)} to lend right now.</p>
              </Empty>
            )}
          </Boundary>
        </section>

        <section className="sec rv">
          <SecHead title="The market itself" side="From Morpho" />
          <div className="split">
            <div className="ledger">
              <div className="row"><span>Market id</span><span className="addr">{market.id}</span></div>
              <div className="row"><span>Lends</span><a className="addr lnk" href={ex(market.loanToken)} target="_blank" rel="noopener noreferrer">USDG</a></div>
              <div className="row"><span>Collateral</span><a className="addr lnk" href={ex(market.collateral.token)} target="_blank" rel="noopener noreferrer">{market.collateral.name ?? sym ?? "token"}</a></div>
              <div className="row"><span>Loan to value limit</span><span>{rate(market.lltv, 1)}%</span></div>
              <div className="row"><span>Price oracle</span><a className="addr lnk" href={ex(market.oracle)} target="_blank" rel="noopener noreferrer">{market.oracle.slice(0, 10)}...{market.oracle.slice(-6)}</a></div>
              <div className="row"><span>Rate model</span><a className="addr lnk" href={ex(market.irm)} target="_blank" rel="noopener noreferrer">{market.irm.slice(0, 10)}...{market.irm.slice(-6)}</a></div>
              <div className="row"><span>Created at block</span><span>{num(market.createdBlock)}</span></div>
            </div>
            <div>
              <p className="lead" style={{ marginTop: 10 }}>Imperion does not run this market and holds none of its funds. It reads the market&apos;s share price from Morpho&apos;s contract and settles swaps on the change of that price, so a lock pays exactly what the loan was charged.</p>
              <p className="lead">A rate swap fixes the rate. It does not cover a loss of the Morpho market itself.</p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
