import { Prose, type Part } from "@/components/Prose";

export const metadata = { title: "Privacy", description: "What Imperion's site keeps and what it does not: no accounts, no tracking, a few settings in your own browser, and public chain data." };

const PARTS: Part[] = [
  {
    id: "short",
    title: "The short version",
    body: (
      <>
        <p><b>The site has no accounts, no sign up, no advertising and no tracking.</b> It does not ask for your name or any contact detail, and it sets no tracking cookies.</p>
        <p>What it works with is public chain data and a few settings that stay in your own browser.</p>
      </>
    ),
  },
  {
    id: "browser",
    title: "What stays in your browser",
    body: (
      <>
        <p>The site keeps three small things in your browser&apos;s local storage. None of them is sent anywhere.</p>
        <ul>
          <li><b>The edition you chose</b>, night or day.</li>
          <li><b>That you connected a wallet here before</b>, so a reload can reconnect quietly. Not the address, only a yes.</li>
          <li><b>Your practice balance and practice positions</b>, if you use practice mode.</li>
        </ul>
        <p>Clearing the site&apos;s data in your browser removes all three.</p>
      </>
    ),
  },
  {
    id: "wallet",
    title: "Your wallet address",
    body: (
      <>
        <p>When you connect a wallet, or type an address into the portfolio page, the site asks Imperion&apos;s engine for that address&apos;s Morpho loans and Imperion positions. The engine reads them from the public chain and keeps the answer for a few seconds so it does not ask the chain twice.</p>
        <p>An address and everything it does on chain is public and permanent. That is how a blockchain works, and nothing on this site can change or hide it.</p>
      </>
    ),
  },
  {
    id: "server",
    title: "What the servers see",
    body: (
      <>
        <p>Like any site, the server that sends you these pages sees your internet address and what you asked for. The engine counts requests per internet address for one minute at a time, to stop any one visitor overloading it, and then forgets the count.</p>
        <p>Whoever hosts the site and the engine may keep ordinary server logs for a limited time for security and fault finding. They are not used to build a profile of you and are not sold or shared for advertising.</p>
      </>
    ),
  },
  {
    id: "others",
    title: "Others you reach through the site",
    body: (
      <>
        <p>Some things happen between your browser and someone else, under their own privacy terms:</p>
        <ul>
          <li><b>Your wallet</b> sees the site you connect to and the transactions you sign.</li>
          <li><b>Robinhood Chain&apos;s public node</b> answers when the site checks a token allowance for a transaction you are preparing.</li>
          <li><b>The block explorer</b> opens when you follow a link to an address or a transaction.</li>
          <li><b>MetaMask</b> opens if you tap Connect on a phone with no wallet in the browser, or its download page on a computer.</li>
        </ul>
        <p>The fonts and pictures on this site are served by the site itself, not by an outside service.</p>
      </>
    ),
  },
  {
    id: "changes",
    title: "Changes",
    body: <p>If the site starts keeping anything more than this page describes, this page will say so first. The version here is the one that applies.</p>,
  },
];

export default function Privacy() {
  return <Prose plate kicker="Privacy" side="What is kept" title={<>Very little is kept, <em>and none of it is you.</em></>} deck="No accounts, no tracking, no advertising. A few settings in your own browser, and the public record of the chain." parts={PARTS} />;
}
