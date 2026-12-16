import { Boundary } from "@/components/Boundary";
import { Empty, PageHead, SecHead } from "@/components/PageHead";
import { CurveView } from "@/components/app/CurveView";
import { getBoard, getCurve, getPools } from "@/lib/data";
import { compact, marketName, pct } from "@/lib/format";

export const metadata = { title: "Rate curve", description: "The expected Morpho USDG rate for 7, 30, 90 and 180 days on Robinhood Chain, one pool per term, and what each market actually charged looking back." };

export default async function CurvePage({ searchParams }: { searchParams: Promise<{ market?: string }> }) {
  const { market } = await searchParams;
  const board = await getBoard();
  const first = (market && board.rows.find((r) => r.id === market)?.id) || board.rows[0]?.id || null;
  const [curve, pools] = await Promise.all([first ? getCurve(first) : null, getPools()]);
  const name = (id: string) => marketName(board.rows.find((r) => r.id === id)?.collateral.symbol);
  return (
    <main id="main" className="pg plate">
      <div className="pg-in">
        <PageHead kicker="Rate curve" side="7, 30, 90 and 180 days" title={<>A price for <em>each stretch of time.</em></>}>
          <p className="deck">Each term is its own pool with its own price. Side by side, the four prices are a rate curve: what the market expects Morpho&apos;s rate to average over the next week, month, quarter and half year.</p>
        </PageHead>
        <Boundary label="The curve"><CurveView initialMarket={first} initial={curve} /></Boundary>
        <section className="sec rv">
          <SecHead title="The pools" side={pools.deployed ? `${pools.pools.length} pools` : "Not deployed yet"} />
          <Boundary label="The pools">
            {pools.pools.length ? (
              <div className="tbl-w">
                <table className="tbl">
                  <thead><tr><th>Pool</th><th>Expected rate</th><th className="hide-s">Value</th><th>Free</th><th className="hide-s">Imbalance</th></tr></thead>
                  <tbody>
                    {pools.pools.map((p) => (
                      <tr key={p.id}>
                        <td className="nm">{name(p.market)}<small>{p.side === 0 ? "Borrow" : "Supply"} side, {Math.round(p.term / 86_400)} days</small></td>
                        <td className="big">{p.ready && p.mid ? pct(p.mid) : "not ready"}</td>
                        <td className="hide-s">{compact(p.value)}</td>
                        <td>{compact(p.free)}</td>
                        <td className="hide-s">{compact(p.imbalance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty label="Pools" title="No pools yet. They are created when the contracts are deployed.">
                <p>A pool is the other side of every swap and cap on its market, side and term. Its liquidity sits in a band around Morpho&apos;s 6 hour average rate and follows it every block, with no keeper. Until the pools exist there is no fixed rate to show, so none is shown.</p>
              </Empty>
            )}
          </Boundary>
        </section>
        <section className="sec rv">
          <SecHead title="How a pool sets its price" side="The mechanics" />
          <div className="cols">
            <div><h3>Centred on the average.</h3><p>The band&apos;s middle is Morpho&apos;s 6 hour average rate, not the rate of one block. A single large borrow adds almost nothing to it.</p></div>
            <div><h3>Moved by demand.</h3><p>The more borrowers lock, the higher the pool&apos;s fixed rate goes inside the band. The more lenders fix, the lower. A trade gets the average over its size.</p></div>
            <div><h3>A fee, not a spread.</h3><p>The pool charges a visible fee on the amount for the term, paid at opening. Closing early pays the fee for the time that was left.</p></div>
          </div>
        </section>
      </div>
    </main>
  );
}
