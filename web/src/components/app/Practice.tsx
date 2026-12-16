"use client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useLive } from "@/components/Live";
import { Empty, SecHead } from "@/components/PageHead";
import { dateShort, dateTime, duration, marketName, parseAmount, parsePct, pct, rate, usdg } from "@/lib/format";
import { end, fresh, open, paidIn, practiceStore, price, value, START_BALANCE, type Kind, type PracticePosition, type Value } from "@/lib/practice";
import { Amount, MarketSelect, Row, Terms } from "./Fields";

const HALF = 5n * 10n ** 15n;
const NAME: Record<Kind, string> = { lock: "Lock", earn: "Fixed deposit", cap: "Rate cap" };
const TAB: Record<Kind, string> = { lock: "Lock a rate", earn: "Earn a fixed rate", cap: "Buy a cap" };
const signed = (v: bigint, dp = 4) => `${v > 0n ? "+" : v < 0n ? "-" : ""}${usdg(v < 0n ? -v : v, dp)}`;

/** Practice mode: 25,000 practice USDG, no wallet. Positions open against the live Morpho rates and move as the
 *  real rate moves. Everything is kept in this browser. */
export function Practice() {
  const { board } = useLive();
  const stored = useSyncExternalStore(practiceStore.subscribe, practiceStore.get, practiceStore.server);
  const state = stored ?? fresh();
  const [kind, setKind] = useState<Kind>("lock");
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState("10,000");
  const [days, setDays] = useState(30);
  const [typed, setTyped] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const at = board.at ?? 0;
  const row = board.rows.find((r) => r.id === picked) ?? board.rows[0] ?? null;
  const strikeText = typed ?? (row ? rate((BigInt(row.avgBorrowApr) / HALF + 2n) * HALF) : "5.00");
  const balance = BigInt(state.balance);
  const t = price(kind, row, parseAmount(text), days, kind === "cap" ? parsePct(strikeText) : null, balance);

  const openOnes = state.positions.filter((p) => p.status === "open");
  const ended = state.positions.filter((p) => p.status === "ended");
  const values = useMemo(() => {
    const m = new Map<number, Value>();
    for (const p of openOnes) {
      const r = board.rows.find((x) => x.id === p.market);
      if (r && at) m.set(p.id, value(p, r, at));
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, board]);

  // a position past its last day settles, and a lock whose margin no longer covers it is closed, as a keeper would
  useEffect(() => {
    let s = state;
    let changed = false;
    for (const p of openOnes) {
      const v = values.get(p.id);
      if (!v) continue;
      if (v.matured) {
        s = end(s, p.id, v, "settled", at);
        changed = true;
      } else if (v.under) {
        s = end(s, p.id, v, "liquidated", at);
        changed = true;
      }
    }
    if (changed) practiceStore.set(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values]);

  const inPositions = openOnes.reduce((sum, p) => sum + (values.get(p.id)?.payout ?? paidIn(p)), 0n);
  const total = balance + inPositions;
  const change = total - START_BALANCE;

  const place = () => {
    if (!t.ok || !row || !at) return;
    practiceStore.set(open(state, kind, row, t, days, at));
    setNote(`${NAME[kind]} opened on the ${row.collateral.symbol ?? "chosen"} market. It is in the list below.`);
  };
  const close = (p: PracticePosition) => {
    const v = values.get(p.id);
    if (!v) return;
    practiceStore.set(end(state, p.id, v, "closed", at));
    setNote(`${NAME[p.kind]} closed. ${usdg(v.payout)} practice USDG went back to the balance.`);
  };
  const reset = () => {
    practiceStore.set(null);
    setNote("Started over with 25,000 practice USDG.");
  };

  return (
    <>
      <div className="ans four" id="practice-figures">
        <div><span className="mono">Practice balance</span><div className="v" id="practice-balance">{usdg(balance)}</div><p className="s">Practice USDG, free to open positions with. It has no value and cannot be withdrawn.</p></div>
        <div><span className="mono">In open positions</span><div className="v">{usdg(inPositions)}</div><p className="s">What the open positions would pay back if they ended at this block.</p></div>
        <div><span className="mono">Since you started</span><div className="v">{signed(change, 2)}</div><p className="s">Balance and positions together, against the 25,000 you began with.</p></div>
        <div><span className="mono"><span className="live-dot"></span>Open</span><div className="v">{openOnes.length}</div><p className="s">{ended.length ? `${ended.length} ended. ` : ""}Valued again at every board refresh, every 15 seconds.</p></div>
      </div>

      <section className="sec">
        <div className="prac-bar">
          <span className="pill on">Practice mode: no wallet, no funds, this browser only</span>
          <button type="button" className="go" onClick={reset}>Start over with 25,000</button>
        </div>
        <div className="tabs" role="tablist" aria-label="What to practise">
          {(Object.keys(TAB) as Kind[]).map((k) => (
            <button key={k} role="tab" aria-selected={k === kind} className={k === kind ? "on" : undefined} onClick={() => { setKind(k); setNote(null); }}>{TAB[k]}</button>
          ))}
        </div>
        <div className="desk tabbed">
          <div className="form">
            <MarketSelect value={row?.id ?? ""} onChange={(id) => { setPicked(id); setTyped(null); }} side={kind === "earn" ? "supply" : "borrow"} />
            <Amount label={kind === "earn" ? "Practice deposit" : kind === "lock" ? "Practice loan to lock" : "Practice loan to cover"} value={text} onChange={setText} unit="practice USDG" />
            {kind === "cap" ? <Amount label="Never pay above" value={strikeText} onChange={setTyped} unit="% per annum" /> : null}
            <Terms value={days} onChange={setDays} />
            <div className="act">
              <button type="button" className="cta pri" id="practice-open" onClick={place} disabled={!t.ok}>Open practice {NAME[kind].toLowerCase()}</button>
              <p className="act-why" aria-live="polite">{t.ok ? note ?? "Before launch there is no pool, so practice fixes at Morpho's 6 hour average, the rate every pool is centred on." : `${t.why}.`}</p>
            </div>
          </div>
          <div className="quote" aria-live="polite">
            <span className="mono hd2">{row ? `${marketName(row.collateral.symbol)}, practice terms` : "Practice terms"}</span>
            <div className="ledger">
              <Row k={kind === "earn" ? "Morpho supply rate now" : "Morpho borrow rate now"}>{row ? pct(kind === "earn" ? row.supplyApr : row.borrowApr) : "n/a"}</Row>
              {kind === "cap" ? <Row k="Your cap">{pct(t.rate)}</Row> : <Row k="Rate you fix: the 6 hour average">{row ? pct(t.rate) : "n/a"}</Row>}
              <Row k="Fee, 0.20% a year for the term">{usdg(t.fee)}</Row>
              {kind === "lock" ? <Row k="Margin held in the lock">{usdg(t.margin)}</Row> : null}
              {kind === "earn" ? <Row k="Goes into the deposit">{usdg(t.notional)}</Row> : null}
              {kind === "cap" ? <Row k="Premium by the cap formula">{usdg(t.premium)}</Row> : null}
              {kind === "cap" ? <Row k="Most it can pay">{usdg(t.maxPayout)}</Row> : null}
              <Row k="Ends">{at ? dateShort(at + days * 86_400) : "n/a"}</Row>
            </div>
            <div className="get">
              <span className="mono mute">{kind === "earn" ? "You would hold at the end, exactly" : "Leaves the practice balance now"}</span>
              <div className="v">{usdg(kind === "earn" ? t.atEnd : t.pay)}<small>practice USDG</small></div>
              <p className="get-n">{kind === "lock" ? "The margin comes back at the end with the lock's result: you gain when Morpho's rate runs above the rate you fixed, and pay when it runs below." : kind === "earn" ? "The deposit earns Morpho's real floating rate. The practice swap turns it into the fixed rate, so the end figure does not move." : "Paid once. If Morpho's average for the term goes over your cap, the cap pays the difference at the end."}</p>
            </div>
          </div>
        </div>
      </section>

      <section className="sec">
        <SecHead title="Open practice positions" side={at ? `Valued at ${dateTime(at)}` : "Waiting for the board"} />
        {openOnes.length ? (
          <div className="tbl-w">
            <table className="tbl" id="practice-open-list">
              <thead><tr><th>Position</th><th>Fixed at</th><th className="hide-s">Morpho since</th><th>Result so far</th><th className="hide-s">Ends in</th><th className="hide-m">If ended now</th><th></th></tr></thead>
              <tbody>
                {openOnes.map((p) => {
                  const v = values.get(p.id);
                  return (
                    <tr key={p.id}>
                      <td className="nm">{NAME[p.kind]}, {usdg(p.notional, 0)}<small>{marketName(p.symbol)}, {p.days} days, opened {dateShort(p.openedAt)}</small></td>
                      <td className="big">{pct(p.rate)}</td>
                      <td className="hide-s">{v ? pct(v.realized) : "n/a"}</td>
                      <td className={v && v.result < 0n ? "pos-dn" : "pos-up"}>{v ? signed(v.result) : "Market not on the board"}</td>
                      <td className="hide-s">{at ? duration(p.maturity - at) : "n/a"}</td>
                      <td className="hide-m">{v ? usdg(v.payout) : "n/a"}</td>
                      <td>{p.kind === "cap" ? <span className="mu hide-s">Settles at the end</span> : <button type="button" className="cta" onClick={() => close(p)} disabled={!v}>Close</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="tbl-n">Morpho since is the floating rate the market has actually charged since the position opened, from the change of its index. Result so far sets that against the rate you fixed. A lock gains when floating runs above it; a fixed deposit shows the fixed interest earned; a cap shows its payout so far less what it cost.</p>
          </div>
        ) : (
          <Empty label="Positions" title="No practice positions open. Open one above and it appears here.">
            <p>Each one is valued against Morpho&apos;s real index at every board refresh, so you can watch it move as the rate moves. The figures change slowly: a rate is a yearly number, and a minute is a small part of a year.</p>
          </Empty>
        )}
      </section>

      {ended.length ? (
        <section className="sec">
          <SecHead title="Ended" side={`${ended.length} practice ${ended.length === 1 ? "position" : "positions"}`} />
          <div className="tbl-w">
            <table className="tbl">
              <thead><tr><th>Position</th><th>Fixed at</th><th>Result</th><th>Paid back</th><th className="hide-s">How it ended</th></tr></thead>
              <tbody>
                {ended.map((p) => (
                  <tr key={p.id}>
                    <td className="nm">{NAME[p.kind]}, {usdg(p.notional, 0)}<small>{marketName(p.symbol)}, {p.days} days, opened {dateShort(p.openedAt)}</small></td>
                    <td className="big">{pct(p.rate)}</td>
                    <td>{signed(BigInt(p.result ?? "0"))}</td>
                    <td>{usdg(p.payout)}</td>
                    <td className="hide-s">{p.endedHow === "settled" ? "Settled at the end" : p.endedHow === "liquidated" ? "Margin ran out" : "Closed early"}{p.endedAt ? `, ${dateShort(p.endedAt)}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}
