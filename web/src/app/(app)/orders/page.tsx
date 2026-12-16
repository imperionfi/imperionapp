import { Boundary } from "@/components/Boundary";
import { PageHead, SecHead } from "@/components/PageHead";
import { OrderDesk } from "@/components/app/OrderDesk";
import { clock } from "@/lib/data";

export const metadata = { title: "Limit orders", description: "Name the fixed rate you want on a Morpho USDG market. The order locks your loan or opens your fixed deposit only when the pool's rate reaches it." };

export default function Orders() {
  const now = clock();
  return (
    <main id="main" className="pg">
      <div className="pg-in">
        <PageHead kicker="Limit orders" side="Name your rate" title={<>Lock only at <em>your number.</em></>}>
          <p className="deck">Not happy with today&apos;s fixed rate? Leave an order. It locks your loan, or opens your fixed deposit, only when the pool&apos;s rate reaches the number you name.</p>
        </PageHead>
        <Boundary label="The order desk"><OrderDesk now={now} /></Boundary>
        <section className="sec rv">
          <SecHead title="How an order behaves" side="The mechanics" />
          <div className="cols">
            <div><h3>The contract holds it.</h3><p>The order&apos;s USDG sits in the orders contract, which has no owner and no settings. Only you can cancel it.</p></div>
            <div><h3>Anyone can run it.</h3><p>Once the pool&apos;s rate reaches your limit, anyone may run the order for its tip. Imperion&apos;s keeper checks every 15 seconds.</p></div>
            <div><h3>Exactly your trade.</h3><p>It opens the same lock or deposit you would have opened yourself, to your wallet, and never at a worse rate than your limit.</p></div>
          </div>
        </section>
      </div>
    </main>
  );
}
