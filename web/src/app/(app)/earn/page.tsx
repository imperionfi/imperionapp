import Link from "next/link";
import { Boundary } from "@/components/Boundary";
import { PageHead, SecHead } from "@/components/PageHead";
import { EarnDesk } from "@/components/app/EarnDesk";
import { clock } from "@/lib/data";

export const metadata = { title: "Earn a fixed rate", description: "One USDG deposit into a Morpho market on Robinhood Chain with its rate locked in the same transaction, for 7, 30, 90 or 180 days." };

export default async function Earn({ searchParams }: { searchParams: Promise<{ market?: string }> }) {
  const { market } = await searchParams;
  const now = clock();
  return (
    <main id="main" className="pg plate">
      <div className="pg-in">
        <PageHead kicker="Earn a fixed rate" side="For lenders" title={<>Know the ending <em>before you begin.</em></>}>
          <p className="deck">One deposit goes into Morpho and its rate is locked in the same transaction. At the end of the term the position holds the deposit plus the fixed interest, whatever the floating rate did in between.</p>
        </PageHead>
        <Boundary label="The deposit desk"><EarnDesk initialMarket={market && /^0x[0-9a-f]{64}$/.test(market) ? market : null} now={now} /></Boundary>
        <section className="sec rv">
          <SecHead title="How a fixed deposit behaves" side="The mechanics" />
          <ol className="notes">
            <li><b>The deposit is the margin.</b>Your USDG sits in the Morpho market and backs the swap that fixes its rate. Nothing extra to post.</li>
            <li><b>Floating out, fixed in.</b>The deposit earns Morpho&apos;s floating rate. The swap pays that away and receives the fixed rate.</li>
            <li><b>Leave early at the market.</b>Closing before the end settles at the pool&apos;s rate then, which can be better or worse than the rate you fixed.</li>
            <li><b>It fixes the rate, not the market.</b>If the Morpho market itself writes off bad debt, that loss is the lender&apos;s, as it would be in Morpho directly.</li>
          </ol>
          <p className="tbl-n">Settlement withdraws from Morpho. If the market is fully borrowed at that moment it waits, and both sides keep running, so the rate stays fixed. More on the <Link className="lnk" href="/legal/risk">risk page</Link>.</p>
        </section>
      </div>
    </main>
  );
}
