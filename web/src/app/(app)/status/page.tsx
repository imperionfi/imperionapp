import { Boundary } from "@/components/Boundary";
import { Empty, PageHead, SecHead } from "@/components/PageHead";
import { Refresh } from "@/components/Refresh";
import { clock, getHealth, getKeepers, getUptime } from "@/lib/data";
import { ago, dateTime, fixed, num, shortAddr } from "@/lib/format";

export const metadata = { title: "Status", description: "Whether Imperion's engine, its data sources and its keepers are current: health, 24 hours of uptime in quarter hours, and each keeper's last run." };

const KEEPER: Record<string, string> = {
  poke: "Writes rate observations when one is due",
  settle: "Settles swaps and caps from their last day",
  liquidate: "Starts and runs liquidation auctions",
  stop: "Closes swaps that reached their loss limit",
  orders: "Runs limit orders once their rate is reached",
  vaults: "Restores a vault's split between pools",
  burn: "Fills the burn pot and calls the burn",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default async function Status() {
  const [health, uptime, keepers] = await Promise.all([getHealth(), getUptime(), getKeepers()]);
  const now = clock();
  const list = keepers.keepers.length ? keepers.keepers : health?.keepers ?? [];
  return (
    <main id="main" className="pg">
      <Refresh every={30} />
      <div className="pg-in">
        <PageHead kicker="Status" side={health ? (health.ok ? "All current" : "Catching up") : "No answer"} title={health ? (health.ok ? <>Everything is <em>current.</em></> : <>The engine is <em>catching up.</em></>) : <>The engine is <em>not answering.</em></>}>
          <p className="deck">Imperion&apos;s engine reads Morpho on Robinhood Chain, keeps the rate history and serves every figure on this site. This page is its own report on itself, checked once a minute.</p>
        </PageHead>

        <Boundary label="The health figures">
          {health ? (
            <div className="ans four">
              <div><span className="mono">Rate board</span><div className="v">{health.engine.lastBoardAt ? ago(health.engine.lastBoardAt, now) : "never"}</div><p className="s">When the board was last read from the chain. It refreshes every 15 seconds.</p></div>
              <div><span className="mono">History</span><div className="v">{health.history.caughtUp ? "Current" : `${num(health.history.behindBlocks)} behind`}</div><p className="s">Followed through block {num(health.history.throughBlock)} of {num(health.history.chainHead)}.</p></div>
              <div><span className="mono">Markets</span><div className="v">{num(health.markets.usdg)}</div><p className="s">Morpho USDG markets this engine follows. {health.markets.live} have borrowers, {health.markets.tracked} are on the board.</p></div>
              <div><span className="mono">Engine</span><div className="v">{health.engine.startedAt ? ago(health.engine.startedAt, now).replace(" ago", "") : "n/a"}</div><p className="s">Since it last started, on {health.engine.startedAt ? dateTime(health.engine.startedAt) : "n/a"}. Version {health.engine.version}.</p></div>
            </div>
          ) : (
            <Empty label="Health" title="The engine did not answer just now.">
              <p>This page reads the engine directly, so when the engine is down the page says so instead of showing old figures. It checks again every 30 seconds.</p>
            </Empty>
          )}
        </Boundary>

        <section className="sec rv">
          <SecHead title="The last 24 hours" side="One bar per quarter hour" />
          <Boundary label="The uptime record">
            {uptime?.rows.length ? (
              <>
                {uptime.rows.map((r) => (
                  <div className="up" key={r.kind + r.name}>
                    <div className="up-h"><b>{cap(r.name)}</b><span className="mono">{r.uptime === null ? "No checks yet" : `${(Math.floor(r.uptime * 1000) / 10).toFixed(1)}% of ${num(r.checks)} checks passed`}</span></div>
                    <div className="bars" role="img" aria-label={`${r.name}: uptime over the last 24 hours`}>
                      {r.slots.map((s, i) => <i key={i} className={s === null ? undefined : s >= 0.999 ? "ok" : s > 0 ? "part" : "down"}></i>)}
                    </div>
                    <div className="up-f mono"><span>24 hours ago</span><span>{r.incidents.length ? `${r.incidents.length} ${r.incidents.length === 1 ? "interruption" : "interruptions"}, the last at ${dateTime(r.incidents[0]!.to)}` : "No interruptions on record"}</span><span>Now</span></div>
                  </div>
                ))}
                <p className="tbl-n">A full bar is a quarter hour in which every check passed. A half bar is one with a failed check, a low bar one where every check failed. A thin line means the engine was not running, so there is no record: {uptime.since ? `this record starts on ${dateTime(uptime.since)}.` : "the record has not started."}</p>
              </>
            ) : (
              <Empty label="Uptime" title="There is no uptime record to show yet."><p>The engine writes one check a minute for itself and each of its data sources. The record appears here once it has some.</p></Empty>
            )}
          </Boundary>
        </section>

        <section className="sec rv">
          <SecHead title="Keepers" side={list.some((k) => k.on) ? `${list.filter((k) => k.on).length} running` : "Off until the contracts are live"} />
          <Boundary label="The keepers">
            {list.length ? (
              <div className="tbl-w">
                <table className="tbl">
                  <thead><tr><th>Keeper</th><th>State</th><th className="hide-s">Checks every</th><th>Last run</th><th className="hide-m">Last result</th></tr></thead>
                  <tbody>
                    {list.map((k) => (
                      <tr key={k.name}>
                        <td className="nm">{cap(k.name)}<small>{KEEPER[k.name] ?? "Keeper"}</small></td>
                        <td><span className={k.on ? "pill on" : "pill"}>{k.on ? <span className="live-dot"></span> : null}{k.on ? "Running" : "Off"}</span></td>
                        <td className="hide-s">{k.everySeconds >= 60 ? `${Math.round(k.everySeconds / 60)} min` : `${k.everySeconds} s`}</td>
                        <td>{k.lastRunAt ? ago(k.lastRunAt, now) : "Not yet"}</td>
                        <td className="hide-m mu">{k.lastError ? "Failed, will retry" : k.lastDetail ?? "Nothing to report"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {(keepers.wallets ?? []).map((w) => (
                  <p key={w.address} className="tbl-n">
                    Keeper wallet {shortAddr(w.address)} ({w.roles.join(", ")}): {w.ethWei ? `${fixed(w.ethWei, 18, 4)} ETH for gas` : "balance not read yet"}{w.low ? ". Low on gas." : "."}
                  </p>
                ))}
                <p className="tbl-n">Keepers only call functions anyone may call: settle, liquidate, run an order, burn. Each turns on when its contracts are deployed. None of them is needed to read a rate: the floating side of every swap is read from Morpho in the same transaction.</p>
              </div>
            ) : (
              <Empty label="Keepers" title="The keeper list is not answering right now." />
            )}
          </Boundary>
        </section>
      </div>
    </main>
  );
}
