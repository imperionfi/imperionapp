import Link from "next/link";
import { Boundary } from "@/components/Boundary";
import { PageHead, SecHead } from "@/components/PageHead";
import { Practice } from "@/components/app/Practice";

export const metadata = { title: "Practice mode", description: "Start with 25,000 practice USDG and no wallet. Lock a rate, earn a fixed rate or buy a cap against the live Morpho rates on Robinhood Chain, and watch the position move as the real rate moves." };

export default function PracticePage() {
  return (
    <main id="main" className="pg">
      <div className="pg-in">
        <PageHead kicker="Practice mode" side="No wallet needed" title={<>Rehearse it on <em>the live rate.</em></>}>
          <p className="deck">You start with 25,000 practice USDG. Lock a rate, earn a fixed one or buy a cap, and each position is measured against Morpho&apos;s real rate from the moment you open it. Nothing here touches a wallet or a chain.</p>
        </PageHead>
        <Boundary label="Practice mode"><Practice /></Boundary>
        <section className="sec rv">
          <SecHead title="What is real here, and what is not" />
          <div className="cols">
            <div><h3>Real: the rates.</h3><p>Every figure comes from Morpho&apos;s live USDG markets. A position&apos;s floating side is the actual change of Morpho&apos;s index since you opened it.</p></div>
            <div><h3>Real: the arithmetic.</h3><p>Margin, fees, the cap formula and settlement use the same integer arithmetic as the contracts, through the SDK.</p></div>
            <div><h3>Not real: the balance.</h3><p>Practice USDG is a number in this browser. It is worth nothing, cannot be moved, and disappears if you clear the site&apos;s data.</p></div>
          </div>
          <p className="tbl-n">One difference from the live contracts: with no pool yet, practice fixes at Morpho&apos;s 6 hour average. A live pool&apos;s rate also moves with what other traders are doing. How liquidation, caps and the safety rules work is on the <Link className="lnk" href="/legal/risk">risk page</Link>.</p>
        </section>
      </div>
    </main>
  );
}
