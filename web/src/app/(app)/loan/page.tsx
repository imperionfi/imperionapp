import Link from "next/link";
import { Boundary } from "@/components/Boundary";
import { PageHead, SecHead } from "@/components/PageHead";
import { LoanDesk } from "@/components/app/LoanDesk";
import { clock, getPools } from "@/lib/data";

export const metadata = { title: "Fixed-rate loan", description: "Post collateral on Morpho, borrow USDG and lock the rate for 7, 30, 90 or 180 days on Robinhood Chain, in one step from your own wallet." };

export default async function Loan({ searchParams }: { searchParams: Promise<{ market?: string }> }) {
  const { market } = await searchParams;
  const now = clock();
  // the markets Imperion has a rate pool for: their collateral leads the desk, since those loans can be locked
  const pooled = [...new Set((await getPools()).pools.map((p) => p.market.toLowerCase()))];
  return (
    <main id="main" className="pg">
      <div className="pg-in">
        <PageHead kicker="Fixed-rate loan" side="For borrowers" title={<>Borrow at a rate <em>that stays put.</em></>}>
          <p className="deck">Pick your collateral, an amount and a term. Your wallet posts the collateral on Morpho, borrows the USDG and locks the rate for the term, in one step. The loan lives in Morpho. The lock fixes what it costs.</p>
        </PageHead>
        <Boundary label="The loan desk"><LoanDesk initialMarket={market && /^0x[0-9a-f]{64}$/.test(market) ? market : null} pooled={pooled} now={now} /></Boundary>
        <section className="sec rv">
          <SecHead title="How a fixed-rate loan behaves" side="The mechanics" />
          <ol className="notes">
            <li><b>One list of calls.</b>Approve, post collateral, borrow, lock. A wallet that can batch signs once and they run together or not at all. Any other wallet takes them one by one.</li>
            <li><b>A safe loan to value.</b>The desk stops at four fifths of the level where Morpho liquidates, so a new loan starts with room to breathe.</li>
            <li><b>The margin comes out of the loan.</b>The lock holds a small margin in USDG, taken from what you borrow. It comes back at the end with the lock&apos;s result.</li>
            <li><b>No rate, no lock.</b>When Imperion has no rate for a market, the desk says so. You can borrow on Morpho alone and lock later, or wait.</li>
          </ol>
          <p className="tbl-n">Already have a Morpho loan? <Link className="lnk" href="/lock">Lock its rate</Link> on the lock desk. A loan can be liquidated by Morpho if its collateral falls, and a lock can be liquidated if rates fall far enough. The full rules are on the <Link className="lnk" href="/legal/risk">risk page</Link>.</p>
        </section>
      </div>
    </main>
  );
}
