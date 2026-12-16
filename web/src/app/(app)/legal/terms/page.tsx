import Link from "next/link";
import { Prose, type Part } from "@/components/Prose";

export const metadata = { title: "Terms", description: "The terms of using Imperion: at your own risk, tokens and positions can lose all value, nothing is advice or a promise, and not available where prohibited." };

const PARTS: Part[] = [
  {
    id: "what-imperion-is",
    title: "What Imperion is",
    body: (
      <>
        <p>Imperion is a set of smart contracts on Robinhood Chain, an engine that reads public chain data, and this site. Together they let a wallet fix, cap or trade the interest rate of Morpho&apos;s USDG lending markets.</p>
        <p>The site is an interface. It reads public data and prepares transactions that your own wallet signs and sends. It never holds your funds or your keys, and it cannot move anything for you. You can use the contracts without it.</p>
      </>
    ),
  },
  {
    id: "own-risk",
    title: "You use it at your own risk",
    body: (
      <>
        <p><b>Imperion is experimental software, used entirely at your own risk.</b> The contracts have been tested but not audited by an outside firm, and no test finds every fault. Software can fail, and so can the chain, the lending markets and the price feeds it depends on.</p>
        <p><b>Tokens and positions can lose all of their value.</b> A lock, a swap or a vault deposit can lose its whole margin or deposit. A cap can end worth nothing. The Imperion token can go to zero. Only use what you can afford to lose completely.</p>
        <p>The ways a position can lose are set out plainly on the <Link className="lnk" href="/legal/risk">risk page</Link>. Read it before you sign anything.</p>
      </>
    ),
  },
  {
    id: "no-advice",
    title: "Nothing here is advice or a promise",
    body: (
      <>
        <p><b>Nothing on this site is financial, investment, legal or tax advice.</b> Rates, quotes, lookbacks and practice results describe what the contracts and the markets did or would do. They are not a recommendation to do anything.</p>
        <p><b>Nothing here is a promise of any return.</b> A fixed rate is fixed by a contract, with the limits the risk page describes. Past rates say nothing certain about future ones. Figures on the site are read from the chain and can be late, incomplete or wrong; the chain itself is the record.</p>
        <p>You decide for yourself, and you are responsible for your own taxes and for following the rules that apply to you.</p>
      </>
    ),
  },
  {
    id: "where",
    title: "Not available where prohibited",
    body: (
      <>
        <p><b>Do not use Imperion where using it is prohibited.</b> It is not offered to anyone in a place, or in a situation, where interest rate swaps, the tokens involved or this kind of software are not allowed, or to anyone barred from using them by the sanctions or other rules that apply to them.</p>
        <p>It is your responsibility to know whether you may use it. If you are not sure, do not use it.</p>
      </>
    ),
  },
  {
    id: "practice",
    title: "Practice mode",
    body: (
      <p>Practice mode uses a practice balance that exists only in your browser. Practice USDG is not a token, has no value, cannot be withdrawn or exchanged for anything, and can vanish when your browser&apos;s data is cleared. Results in practice mode are an illustration of the mechanics and not a forecast of what a live position would do.</p>
    ),
  },
  {
    id: "third-parties",
    title: "Things Imperion does not control",
    body: (
      <>
        <p>Imperion reads Morpho, USDG, stock tokens and Chainlink price feeds, and runs on Robinhood Chain. None of them is run by Imperion. Each can change, pause, fail or lose value on its own, and each has its own terms.</p>
        <p>Your wallet is yours. Imperion cannot recover a lost key, reverse a transaction or undo a signature.</p>
      </>
    ),
  },
  {
    id: "no-warranty",
    title: "No warranty, limited liability",
    body: (
      <>
        <p>The software and the site are provided as they are, with no warranty of any kind: not that they are free of faults, not that they will be available, and not that the figures shown are right.</p>
        <p>To the fullest extent the law allows, nobody who built or runs Imperion is liable for any loss that comes from using it, including lost funds, lost profits, failed transactions, faults in the contracts, or faults in anything Imperion depends on.</p>
        <p>The contracts are open source under the MIT license. That license, not these terms, governs the code.</p>
      </>
    ),
  },
  {
    id: "changes",
    title: "Changes",
    body: (
      <p>These terms can change. The version on this page is the one that applies when you use the site. The contracts&apos; own rules change only through a timelock of at least 48 hours, as the <Link className="lnk" href="/legal/risk">risk page</Link> explains. By using Imperion you accept these terms.</p>
    ),
  },
];

export default function Terms() {
  return <Prose kicker="Terms" side="Read before you sign" title={<>The terms, <em>in plain words.</em></>} deck="Four things matter most: you use Imperion at your own risk, tokens and positions can lose all their value, nothing here is advice or a promise, and it is not available where it is prohibited." parts={PARTS} />;
}
