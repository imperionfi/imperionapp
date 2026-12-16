import Link from "next/link";
import { Boundary } from "@/components/Boundary";
import { PageHead } from "@/components/PageHead";
import { PortfolioView } from "@/components/app/PortfolioView";

export const metadata = { title: "Portfolio", description: "A wallet's Morpho USDG loans on Robinhood Chain and its Imperion locks, fixed deposits and caps." };

export default function Portfolio() {
  return (
    <main id="main" className="pg plate">
      <div className="pg-in">
        <PageHead kicker="Portfolio" side="Loans and positions" title={<>What you owe, <em>and what is fixed.</em></>}>
          <p className="deck">Your Morpho USDG loans beside the locks, fixed deposits and caps written on them. Practice positions live on their own page, in <Link className="lnk" href="/practice">practice mode</Link>.</p>
        </PageHead>
        <Boundary label="The portfolio"><PortfolioView /></Boundary>
      </div>
    </main>
  );
}
