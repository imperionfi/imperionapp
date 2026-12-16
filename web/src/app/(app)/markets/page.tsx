import Link from "next/link";
import { Boundary } from "@/components/Boundary";
import { PageHead, SecHead } from "@/components/PageHead";
import { BoardFigures, BoardTable } from "@/components/app/Board";
import { getMarkets } from "@/lib/data";

export const metadata = { title: "Rate board", description: "Every live Morpho USDG market on Robinhood Chain: the borrow rate now, the 6 hour average, utilization, size and what borrowers actually paid over the last day, week and month." };

export default async function Markets() {
  const list = await getMarkets();
  return (
    <main id="main" className="pg">
      <div className="pg-in">
        <PageHead kicker="Rate board" side="Live from Morpho" title={<>Every USDG rate, <em>as it moves.</em></>}>
          <p className="deck">Morpho&apos;s USDG lending markets on Robinhood Chain, largest first. These are the floating rates a lock, a fixed deposit or a cap is written against. Pick a market to see its history.</p>
        </PageHead>
        <Boundary label="The board's figures"><BoardFigures usdgMarkets={list.count} liveMarkets={list.live} /></Boundary>
        <section className="sec rv">
          <SecHead title="The board" side="Updated every 15 seconds" />
          <Boundary label="The rate board"><BoardTable /></Boundary>
        </section>
        <section className="sec rv">
          <SecHead title="What to do with a rate" />
          <div className="cols">
            <div><h3>Lock it.</h3><p>Borrowing on one of these markets? Fix the rate of the loan for 7, 30, 90 or 180 days without moving it.</p><p><Link className="go" href="/lock">Lock your rate <i>&rarr;</i></Link></p></div>
            <div><h3>Earn it, fixed.</h3><p>Deposit USDG into a market with its rate locked in the same transaction, and know the amount at the end.</p><p><Link className="go" href="/earn">Earn a fixed rate <i>&rarr;</i></Link></p></div>
            <div><h3>Cap it.</h3><p>Pay once and never pay above your number for the term, while keeping every lower rate.</p><p><Link className="go" href="/caps">Rate caps <i>&rarr;</i></Link></p></div>
          </div>
        </section>
      </div>
    </main>
  );
}
