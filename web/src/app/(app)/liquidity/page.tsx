import Link from "next/link";
import { Boundary } from "@/components/Boundary";
import { Empty, PageHead, SecHead } from "@/components/PageHead";
import { VaultDesk } from "@/components/app/VaultDesk";
import { getVaults } from "@/lib/data";
import { compact, fixed, pct, shortAddr, usdg } from "@/lib/format";

export const metadata = { title: "Liquidity", description: "Liquidity vaults stand behind Imperion's rate pools on Robinhood Chain: one vault per market, its USDG spread across that market's 7, 30, 90 and 180 day pools, taking fees, cap premiums and the pools' side of every swap." };

export default async function Liquidity() {
  const { deployed, vaults } = await getVaults();
  return (
    <main id="main" className="pg">
      <div className="pg-in">
        <PageHead kicker="Liquidity" side="Vaults" title={<>Stand behind <em>the fixed rate.</em></>}>
          <p className="deck">Every lock, fixed deposit and cap needs someone on the other side. A vault is that side. Each market has its own, its USDG spread across the market&apos;s pools for every term, taking what the pools take, losses included.</p>
        </PageHead>

        <section className="sec rv">
          <SecHead title="The vaults" side={deployed ? `${vaults.length} live` : "Not deployed yet"} />
          <Boundary label="The vaults">
            {vaults.length ? (
              <div className="tbl-w">
                <table className="tbl">
                  <thead><tr><th>Vault</th><th>Holds</th><th>Share price</th><th className="hide-s">Can leave now</th><th className="hide-s">Fees, past week</th><th className="hide-m">Stress loss</th><th className="hide-m">Growth, past week</th></tr></thead>
                  <tbody>
                    {vaults.map((v) => (
                      <tr key={v.vault}>
                        <td className="nm">{v.name}<small>{v.symbol}, {shortAddr(v.vault)}{v.depositsPaused ? ", deposits paused" : ""}</small></td>
                        <td className="big">{compact(v.totalAssets)}</td>
                        <td>{fixed(v.sharePrice, 6, 4)}</td>
                        <td className="hide-s">{compact(v.available)}</td>
                        <td className="hide-s">{v.fees.week ? usdg(v.fees.week) : "n/a"}</td>
                        <td className="hide-m">{compact(v.risk.stressLoss)}</td>
                        <td className="hide-m">{v.pastGrowth.week ? pct(v.pastGrowth.week) : "n/a"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="tbl-n">Growth is what the share price did over the last week, per annum. It is what happened, not a forecast. Stress loss is what the vault&apos;s pools are sized to lose if rates move against their open imbalance for a full term.</p>
              </div>
            ) : (
              <Empty label="Vaults" title="No vault yet. Vaults are deployed with the contracts.">
                <p>When one is live this table shows what it holds, its share price, what can be withdrawn right now, the fees its pools collected and what it is sized to lose in a stress move. Until then there is nothing to show, so nothing is shown.</p>
              </Empty>
            )}
          </Boundary>
        </section>

        <Boundary label="The deposit desk"><VaultDesk vaults={vaults.map((v) => ({ vault: v.vault, name: v.name }))} /></Boundary>

        <section className="sec rv">
          <SecHead title="What a depositor should know" side="The mechanics" />
          <ol className="notes">
            <li><b>It can lose.</b>A vault takes the pools&apos; side of every swap. If rates move against the pools&apos; open positions, the share price falls.</li>
            <li><b>The pool places it.</b>Each pool keeps its liquidity in a band around Morpho&apos;s 6 hour average and moves it every block. Nobody has to steer it.</li>
            <li><b>Withdrawals wait for what is free.</b>USDG leaves from the idle part first, then from each pool&apos;s free liquidity. What backs open swaps and caps stays until they end.</li>
            <li><b>Every term from the first deposit.</b>Each market&apos;s vault starts spread across its eight pools: 7, 30, 90 and 180 days on the borrow and the supply side, with 10% kept idle. A loss on one market stays with that market&apos;s vault.</li>
            <li><b>Rules change slowly.</b>The split between pools is set through a 48 hour timelock. The guardian can pause deposits, never withdrawals.</li>
          </ol>
          <p className="tbl-n">The pools a vault feeds are listed on the <Link className="lnk" href="/curve">curve page</Link>. The full rules are on the <Link className="lnk" href="/legal/risk">risk page</Link>.</p>
        </section>
      </div>
    </main>
  );
}
