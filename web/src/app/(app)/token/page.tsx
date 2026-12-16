import { CopyCa } from "@/components/CopyCa";
import { Boundary } from "@/components/Boundary";
import { BurnClock } from "@/components/BurnClock";
import { Empty, PageHead, SecHead } from "@/components/PageHead";
import { getBurns } from "@/lib/data";
import { dateTime, fixed, num, shortAddr } from "@/lib/format";
import { SITE } from "@/lib/routes";
import { getSettings } from "@/lib/settings";
import { EXPLORER } from "imperion-sdk";

export const metadata = { title: "Token", description: "The Imperion token on Robinhood Chain, bought back and burned through a contract with no owner. Every burn is in the public log." };

export default async function Token() {
  const [b, { ca: saved }] = await Promise.all([getBurns(), getSettings()]);
  const live = !!b.token; // the burn contract is running on chain
  const ca = b.token || saved;
  const t = b.totals;
  return (
    <main id="main" className="pg plate">
      <div className="pg-in">
        <PageHead kicker="Token" side={ca ? "$IMPRN · Live" : "$IMPRN · Not launched yet"} title={<>Bought back, <em>then burned.</em></>}>
          {live ? (
            <p className="deck">$IMPRN is live on Pons on Robinhood Chain. It is bought back and burned through a contract with no owner. This page is the burn log: every burn, as the chain recorded it.</p>
          ) : ca ? (
            <p className="deck">$IMPRN is live on Robinhood Chain. The buyback and burn has not started yet. Once its contract is running, every burn shows up here as the chain recorded it.</p>
          ) : (
            <p className="deck"><b className="tk-st">Not launched yet.</b> $IMPRN launches on Pons on Robinhood Chain. Once it is live, it is bought back and burned through a contract with no owner, and every burn shows up here as the chain recorded it.</p>
          )}
          {ca ? <p className="ca-row"><CopyCa ca={ca} /> <a className="lnk" href={`${EXPLORER}/token/${ca}`} target="_blank" rel="noopener noreferrer">See it on the explorer</a></p> : null}
          <div className="act">
            {ca && SITE.buy ? <a className="cta pri" href={SITE.buy} target="_blank" rel="noopener noreferrer">Buy on Pons <i>&rarr;</i></a> : ca ? null : <button className="cta pri" disabled aria-disabled="true">Buy on Pons</button>}
            {ca ? null : <p className="act-why">Opens when $IMPRN launches.</p>}
          </div>
        </PageHead>

        <Boundary label="The next burn">
          <BurnClock initial={b.next} live={live} launched={!!ca} />
        </Boundary>

        <Boundary label="The burn totals">
          <div className="ans four">
            <div><span className="mono">Burned so far</span><div className="v">{t ? fixed(t.burned, 18, 0) : "0"}</div><p className="s">{live ? "IMPRN removed from the total supply by the burn pot." : "IMPRN. The count starts with the first burn."}</p></div>
            <div><span className="mono">Burns</span><div className="v">{t ? num(t.burns) : "0"}</div><p className="s">{t?.lastBurnAt ? `The last one on ${dateTime(Number(t.lastBurnAt))}.` : "At most one every 30 minutes."}</p></div>
            <div><span className="mono">ETH spent buying</span><div className="v">{t ? fixed(t.ethSpent, 18, 4) : "0"}</div><p className="s">Each burn spends at most 1% of the market&apos;s ETH depth.</p></div>
            <div><span className="mono">Total supply</span><div className="v">{b.totalSupply ? fixed(b.totalSupply, 18, 0) : "n/a"}</div><p className="s">{b.totalSupply ? "Read from the token. It falls by exactly what each burn destroys." : "Shown once the token is live."}</p></div>
          </div>
        </Boundary>

        <section className="sec rv">
          <SecHead title="The burn log" side={b.deployed ? "From the burn pot's events" : ca ? "Not started" : "Starts at launch"} />
          <Boundary label="The burn log">
            {b.burns.length ? (
              <div className="tbl-w">
                <table className="tbl">
                  <thead><tr><th>Burn</th><th>IMPRN burned</th><th>ETH spent</th><th className="hide-s">Bought on</th><th className="hide-s">Called by</th><th>Transaction</th></tr></thead>
                  <tbody>
                    {b.burns.map((x) => (
                      <tr key={x.n}>
                        <td className="nm">No. {x.n}<small>{dateTime(x.ts)}</small></td>
                        <td className="big">{fixed(x.tokensBurned, 18, 0)}</td>
                        <td>{fixed(x.ethSpent, 18, 5)}</td>
                        <td className="hide-s">{x.onCurve ? "The launch curve" : "The pool"}</td>
                        <td className="hide-s">{shortAddr(x.caller)}</td>
                        <td><a className="lnk" href={`${EXPLORER}/tx/${x.tx}`} target="_blank" rel="noopener noreferrer">{shortAddr(x.tx)}</a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty label="Burn log" title={live ? "No burns yet. The first one shows up here." : ca ? "No burns yet. The log starts when the burn contract is running." : "Not launched yet. The log starts when $IMPRN is live."}>
                <p>Each burn will be listed here with the ETH it spent, the tokens it destroyed and its transaction. Nothing is listed before it has happened on chain.</p>
              </Empty>
            )}
          </Boundary>
        </section>

        <section className="sec rv">
          <SecHead title="How the burn works" side="The mechanics" />
          <ol className="notes">
            <li><b>The pot fills.</b>ETH for the buyback reaches the burn pot through a contract whose settings are fixed when it is deployed. Nobody can change them.</li>
            <li><b>A pot collects.</b>The burn pot has no owner and no withdrawal. The only thing it can do with its ETH is buy the token and burn it.</li>
            <li><b>Anyone can call it.</b>At most every 30 minutes, at most 1% of the market&apos;s depth at a time, so a burn cannot be used to move the price.</li>
            <li><b>The supply is checked.</b>The token&apos;s own burn is used, and the pot confirms the total supply fell by exactly what it burned.</li>
          </ol>
          <p className="tbl-n">This describes what the contracts do. It is not a statement about the token&apos;s price. A token can lose all of its value.</p>
        </section>
      </div>
    </main>
  );
}
