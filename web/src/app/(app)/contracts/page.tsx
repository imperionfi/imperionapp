import { Boundary } from "@/components/Boundary";
import { PageHead, SecHead } from "@/components/PageHead";
import { getContracts } from "@/lib/data";
import { NOT_LIVE } from "@/lib/routes";
import { EXPLORER, FEED_USDG_USD, MARGIN_TOKENS, MORPHO, USDG } from "imperion-sdk";

export const metadata = { title: "Contracts", description: "Every contract Imperion runs on Robinhood Chain and every outside contract it reads: Morpho, USDG, the stock tokens taken as margin and their price feeds." };

const IMPRN: [key: "timelock" | "rates" | "pools" | "swaps" | "caps" | "orders" | "margin" | "lens" | "splitter" | "burnPot", name: string, does: string][] = [
  ["rates", "RateOracle", "Reads Morpho's borrow and supply rate for each listed market, keeps the 6 hour average and holds the circuit breaker."],
  ["pools", "RatePools", "The other side of every swap and cap, and the price of each term."],
  ["swaps", "ImperionSwaps", "Locks, fixed deposits and swaps. Each one is a token its holder owns."],
  ["caps", "ImperionCaps", "Rate caps, each fully backed by the pool from the day it is sold."],
  ["orders", "ImperionOrders", "Limit orders. No owner and no settings."],
  ["margin", "MarginAssets", "Values stock tokens posted as margin on their Chainlink feeds, with a haircut."],
  ["lens", "ImperionLens", "Read only: a wallet's loans and the quotes this site shows. No owner."],
  ["timelock", "ImperionTimelock", "Owns every contract that has an owner. Every rule change waits at least 48 hours."],
  ["splitter", "ImperionSplitter", "Passes ETH on to the burn pot, with settings fixed at deployment."],
  ["burnPot", "ImperionBurnPot", "Buys the token with its ETH and burns it. No owner and no withdrawal."],
];

export default async function Contracts() {
  const c = await getContracts();
  const link = (a: string) => <a className="addr lnk" href={`${EXPLORER}/address/${a}`} target="_blank" rel="noopener noreferrer">{a}</a>;
  return (
    <main id="main" className="pg plate">
      <div className="pg-in">
        <PageHead kicker="Contracts" side={`Robinhood Chain, ${c.chainId}`} title={<>Every address, <em>in one place.</em></>}>
          <p className="deck">{c.deployed ? "Imperion's contracts as the engine knows them, and every outside contract they read." : "Imperion's contracts are built and tested but not deployed yet, so they have no addresses. The outside contracts they read are live today and listed below."} Check an address here before you sign anything that claims to be Imperion.</p>
        </PageHead>

        <section className="sec rv">
          <SecHead title="Imperion" side={c.deployed ? "Deployed" : "Not deployed yet"} />
          <Boundary label="Imperion's contracts">
            <div className="tbl-w">
              <table className="tbl" id="imperion-contracts">
                <thead><tr><th>Contract</th><th>Address</th><th className="hide-s wl">What it does</th></tr></thead>
                <tbody>
                  {IMPRN.map(([key, name, does]) => (
                    <tr key={key}>
                      <td className="nm">{name}</td>
                      <td className={c.contracts[key] ? "ad" : "mu"}>{c.contracts[key] ? link(c.contracts[key]!) : "Not deployed yet"}</td>
                      <td className="wrap hide-s">{does}</td>
                    </tr>
                  ))}
                  {c.contracts.vaults.map((v, i) => (
                    <tr key={v}><td className="nm">ImperionVault {c.contracts.vaults.length > 1 ? i + 1 : ""}</td><td className="ad">{link(v)}</td><td className="wrap hide-s">A liquidity vault over the rate pools.</td></tr>
                  ))}
                  {c.contracts.feeds.map((v, i) => (
                    <tr key={v}><td className="nm">ImperionRateFeed {i + 1}</td><td className="ad">{link(v)}</td><td className="wrap hide-s">One pool&apos;s expected rate, readable by other contracts.</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="tbl-n">{c.deployed ? "Read by the engine from the deploy script's address file." : `${NOT_LIVE}: the deploy script writes every address in one run and hands every contract to the timelock. They appear here the moment the engine has them.`} There are no upgradeable proxies: what is deployed is what runs.</p>
            </div>
          </Boundary>
        </section>

        <section className="sec rv">
          <SecHead title="What Imperion reads" side="Live on Robinhood Chain" />
          <div className="tbl-w">
            <table className="tbl">
              <thead><tr><th>Contract</th><th>Address</th><th className="hide-s wl">What it is</th></tr></thead>
              <tbody>
                <tr><td className="nm">Morpho</td><td className="ad">{link(MORPHO.blue)}</td><td className="wrap hide-s">The lending protocol. Every floating rate on this site is the change of its share price.</td></tr>
                <tr><td className="nm">Morpho rate model</td><td className="ad">{link(MORPHO.adaptiveCurveIrm)}</td><td className="wrap hide-s">Sets each market&apos;s borrow rate from how much of it is in use.</td></tr>
                <tr><td className="nm">USDG</td><td className="ad">{link(USDG)}</td><td className="wrap hide-s">The dollar token every market here lends. 6 decimals.</td></tr>
                <tr><td className="nm">USDG / USD feed</td><td className="ad">{link(FEED_USDG_USD)}</td><td className="wrap hide-s">Chainlink. Turns stock prices in dollars into USDG.</td></tr>
                {MARGIN_TOKENS.map((t) => (
                  <tr key={t.symbol}><td className="nm">{t.symbol}<small>Feed open {t.feedHours}</small></td><td className="ad">{link(t.token)}</td><td className="wrap hide-s">A stock token accepted as margin, valued on its Chainlink feed at {t.feed.slice(0, 10)}...{t.feed.slice(-6)}.</td></tr>
                ))}
              </tbody>
            </table>
            <p className="tbl-n">Each address was taken from its primary source and checked against the live chain. A market lends USDG only when its loan token is exactly this USDG address: tokens that merely carry the name are ignored.</p>
          </div>
        </section>
      </div>
    </main>
  );
}
