import Link from "next/link";
import { Boundary } from "@/components/Boundary";
import { PageHead, SecHead } from "@/components/PageHead";
import { CapDesk } from "@/components/app/CapDesk";

export const metadata = { title: "Rate caps", description: "Pay once, and for 7, 30, 90 or 180 days never pay above your number on a Morpho USDG loan, while keeping every lower rate." };

export default async function Caps({ searchParams }: { searchParams: Promise<{ market?: string }> }) {
  const { market } = await searchParams;
  return (
    <main id="main" className="pg">
      <div className="pg-in">
        <PageHead kicker="Rate caps" side="Pay once" title={<>A ceiling on <em>what you pay.</em></>}>
          <p className="deck">Pick the highest rate you are willing to pay. For the term, the cap pays back whatever Morpho charges above it, up to 25 points above. If rates fall, you simply pay less.</p>
        </PageHead>
        <Boundary label="The cap desk"><CapDesk initialMarket={market && /^0x[0-9a-f]{64}$/.test(market) ? market : null} /></Boundary>
        <section className="sec rv">
          <SecHead title="How a cap behaves" side="The mechanics" />
          <div className="cols">
            <div><h3>One payment.</h3><p>The premium and the fee are paid when you buy. There is no margin, nothing to top up and nothing that can be liquidated.</p></div>
            <div><h3>Always backed.</h3><p>The cover stops 25 points above your number. That ceiling lets the pool set the most the cap can pay aside on the day it is sold.</p></div>
            <div><h3>Settled on Morpho.</h3><p>The payout is measured on Morpho&apos;s own borrow index over the term: the interest above your number, nothing estimated.</p></div>
          </div>
          <p className="tbl-n">A cap covers the rate between your number and 25 points above it. Above that, the extra is yours to pay. More on the <Link className="lnk" href="/legal/risk">risk page</Link>.</p>
        </section>
      </div>
    </main>
  );
}
