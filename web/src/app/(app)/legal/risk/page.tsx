import Link from "next/link";
import { Prose, type Part } from "@/components/Prose";

export const metadata = { title: "Risk", description: "How Imperion's positions can lose, explained plainly: margin and liquidation, what a cap does and does not cover, the 48 hour timelock and the circuit breaker." };

const PARTS: Part[] = [
  {
    id: "liquidation",
    title: "Margin and liquidation",
    body: (
      <>
        <p>A lock is a swap, and a swap is backed by margin. To open, you post about 1% of the loan for a 30 day lock and about 5% for a 180 day one (10% a year for the term, plus 0.2%), in USDG or in stock tokens. The longer the term, the further the same move in Morpho&apos;s rate carries the swap&apos;s worth, because it counts for every day left.</p>
        <p><b>What can go wrong:</b> you pay a fixed rate and receive the floating one. If Morpho&apos;s rate falls well below your fixed rate, the swap owes more and more for the time it has left. Its worth is measured as if it were closed right now at the market.</p>
        <p><b>When that worth drops below the maintenance margin</b> (6% a year for the time left, plus 0.1%), anyone may start a liquidation. It is a one hour auction: a discount on your stock margin and a bonus for the liquidator both grow from zero, so the first to accept takes the smallest cut the market will bear. The swap is then closed at the market. What is left goes back to you. You can lose the whole margin.</p>
        <p><b>What you can do:</b> add margin at any time, which ends an auction once you are back above maintenance. Set a loss limit, so the swap is closed for a small tip once its loss reaches your number, before it gets as far as liquidation. Or close it yourself at the market.</p>
        <p>Stock tokens posted as margin are valued on their Chainlink feeds with a haircut of 30%, or 50% while a feed is older than it should be, as one is over a weekend. A falling stock price can bring a liquidation closer on its own.</p>
        <p>Remember what a lock does not change: your Morpho loan is still a Morpho loan, with its own collateral and its own liquidation rules.</p>
      </>
    ),
  },
  {
    id: "caps",
    title: "What a cap covers",
    body: (
      <>
        <p>A cap is paid for once. It needs no margin and cannot be liquidated. The most you can lose is what you paid: the premium and the fee.</p>
        <p><b>It covers a range, not everything.</b> At the end of the term the cap pays the interest Morpho charged above your number, measured on Morpho&apos;s own borrow index, up to 25 points a year above your number. If the average rate for the term ends more than 25 points above it, the part beyond is yours to pay.</p>
        <p>That ceiling is what makes a cap fully backed: the pool sets the most the cap can ever pay aside on the day it is sold.</p>
        <p><b>It is measured on the average for the term.</b> A short spike above your number may pay little or nothing if the rest of the term was below it. If rates never go over your number, the cap ends worth nothing and the premium is gone.</p>
      </>
    ),
  },
  {
    id: "fixed-deposits",
    title: "Fixed deposits",
    body: (
      <>
        <p>A fixed deposit puts your USDG into a Morpho market and fixes its rate with a swap that the deposit itself backs. Rates alone cannot liquidate it.</p>
        <p><b>It fixes the rate, not the market.</b> If the Morpho market itself takes a loss, because bad debt is written off, your deposit is worth less, exactly as it would be in Morpho directly. A rate swap does not cover that.</p>
        <p><b>Leaving early is at the market.</b> Closing before the end settles at the pool&apos;s rate at that moment, which can leave you with less than the fixed figure.</p>
        <p><b>The end can wait.</b> Settling withdraws from Morpho. If every dollar in the market is lent out at that moment, settlement waits until there is liquidity. Both sides keep running meanwhile, so the rate stays fixed.</p>
      </>
    ),
  },
  {
    id: "timelock",
    title: "The timelock",
    body: (
      <>
        <p>Every contract that has an owner is owned by a timelock. <b>Any change to a rule waits at least 48 hours</b> between being announced on chain and taking effect, so anyone can see it coming and leave first. The wait cannot be set below 48 hours.</p>
        <p>Every rule also has limits written into the contracts themselves. A fee, a margin requirement or a band cannot be set outside them, even through the timelock. There are no upgradeable proxies: the code that is deployed is the code that runs.</p>
        <p><b>What this does not protect against:</b> a change inside those limits that you do not like still happens if you do not act within the wait. Open positions keep the terms they were opened with, but renewals and new positions use the rules of the day.</p>
        <p>A separate guardian wallet can act at once, but only to make things safer: halt a market, stop a pool taking trades, pause a margin token or a vault&apos;s deposits. It cannot move funds and cannot change a rule.</p>
      </>
    ),
  },
  {
    id: "circuit-breaker",
    title: "The circuit breaker",
    body: (
      <>
        <p>The rate oracle refuses new risk on a market when something looks wrong. It stops new swaps, caps, renewals and limit orders, and liquidity leaving a pool, when:</p>
        <ul>
          <li>the guardian has halted the market;</li>
          <li>Morpho&apos;s rate model does not answer;</li>
          <li>the market&apos;s price oracle does not answer, which means Morpho itself can take no borrows or liquidations there;</li>
          <li>the rate at this moment is more than 15 points away from the 6 hour average;</li>
          <li>the market wrote off a loss within the last day.</li>
        </ul>
        <p><b>The breaker never locks you in.</b> Closing, settling, adding margin and liquidating keep working whatever its state.</p>
        <p><b>What it means for you:</b> while it is on, you cannot open, and a lock set to renew simply ends instead. Markets that lend against stock tokens trip it whenever their stock price is stale, such as over a weekend, and clear on their own when the price is fresh.</p>
      </>
    ),
  },
  {
    id: "vaults",
    title: "Liquidity vaults",
    body: (
      <>
        <p>A vault is the other side of every lock, deposit and cap. It takes the pools&apos; fees and cap premiums, and it also takes the pools&apos; side of every swap. <b>That side can lose</b>, and when it does the vault&apos;s share price falls.</p>
        <p>Withdrawals come from idle USDG first and then from what is free in each pool. What backs open swaps and caps stays until they end, so a withdrawal can be partial or have to wait.</p>
        <p>If a liquidated swap&apos;s margin does not cover what it owes, the shortfall is the pool&apos;s, and so the vault&apos;s.</p>
      </>
    ),
  },
  {
    id: "everything-else",
    title: "Everything underneath",
    body: (
      <>
        <p><b>The contracts.</b> They have unit, fuzz, invariant and fork tests and a written security review. None of that proves there is no fault. A fault could lose funds.</p>
        <p><b>Morpho, USDG and the feeds.</b> Imperion settles on Morpho&apos;s own numbers. If Morpho, USDG or a Chainlink feed fails, pauses or is changed, positions here are affected. USDG can freeze an address; settlements credit you rather than push to you, so a frozen address cannot block anyone else.</p>
        <p><b>Keepers.</b> Settling, liquidating and running orders are open to anyone, and Imperion runs keepers that do it. If none acts in time, a swap simply keeps running at its agreed rate until someone does, and an order is not run.</p>
        <p><b>The token.</b> The Imperion token is a token. Its price can fall to nothing. The burn lowers the supply; it says nothing about the price.</p>
        <p>These are the risks we know. There may be others. The <Link className="lnk" href="/legal/terms">terms</Link> apply to all of it, and <Link className="lnk" href="/practice">practice mode</Link> lets you watch the mechanics with nothing at stake.</p>
      </>
    ),
  },
];

export default function Risk() {
  return <Prose kicker="Risk" side="How positions can lose" title={<>What can go wrong, <em>said plainly.</em></>} deck="Liquidation, what a cap does and does not cover, the timelock and the circuit breaker: the mechanics, and what each one means for you." parts={PARTS} />;
}
