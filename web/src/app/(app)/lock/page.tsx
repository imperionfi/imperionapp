import Link from "next/link";
import { Boundary } from "@/components/Boundary";
import { PageHead, SecHead } from "@/components/PageHead";
import { LockDesk } from "@/components/app/LockDesk";
import { clock } from "@/lib/data";

export const metadata = { title: "Lock your rate", description: "Fix the rate of a Morpho USDG loan for 7, 30, 90 or 180 days on Robinhood Chain. The loan stays in Morpho; the lock pays or takes the difference to the floating rate." };

export default async function Lock({ searchParams }: { searchParams: Promise<{ market?: string }> }) {
  const { market } = await searchParams;
  const now = clock();
  return (
    <main id="main" className="pg">
      <div className="pg-in">
        <PageHead kicker="Lock your rate" side="For borrowers" title={<>Fix what your loan <em>costs.</em></>}>
          <p className="deck">A lock is a swap sized to your Morpho loan. You pay one fixed rate for the term and receive Morpho&apos;s floating rate back, so the two floating sides cancel. The loan itself never moves.</p>
        </PageHead>
        <Boundary label="The lock desk"><LockDesk initialMarket={market && /^0x[0-9a-f]{64}$/.test(market) ? market : null} now={now} /></Boundary>
        <section className="sec rv">
          <SecHead title="How a lock behaves" side="The mechanics" />
          <ol className="notes">
            <li><b>It is linked to a real loan.</b>The contract checks on chain that the wallet owes at least the locked amount on that market.</li>
            <li><b>Margin stays in the lock.</b>About 1% of the loan for 30 days, in USDG or stock tokens. It comes back at the end with the swap&apos;s result.</li>
            <li><b>It can be liquidated.</b>If rates fall far enough that the margin no longer covers the lock, it is closed by auction. A loss limit closes it earlier.</li>
            <li><b>It ends on its own.</b>From the last day anyone can settle it. With renewal on, the next term opens at the rate then, sized to the loan.</li>
          </ol>
          <p className="tbl-n">No loan yet? <Link className="lnk" href="/loan">Borrow and lock in one step</Link>, with the collateral, the loan and the lock in one list of calls.</p>
          <p className="tbl-n">Want to see one run before the contracts are live? <Link className="lnk" href="/practice">Practice mode</Link> opens a lock with practice USDG against the live rate. The full rules are on the <Link className="lnk" href="/legal/risk">risk page</Link>.</p>
        </section>
      </div>
    </main>
  );
}
