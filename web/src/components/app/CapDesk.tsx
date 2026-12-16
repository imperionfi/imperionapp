"use client";
import { useState } from "react";
import { Action } from "@/components/Action";
import { WalletStep } from "@/components/Wallet";
import { useLive } from "@/components/Live";
import { SecHead } from "@/components/PageHead";
import { imperion, useEngine } from "@/lib/client";
import { marketName, parseAmount, parsePct, pct, noLiquidity, plainReason, rate, usdg } from "@/lib/format";
import type { CapQuote, LockQuote } from "@/lib/types";
import { Amount, MarketSelect, OpensWithLiquidity, Row, Terms } from "./Fields";

const HALF = 5n * 10n ** 15n;
/** A first strike: the next half point above the live average, plus half a point. */
const firstStrike = (avg: string | undefined) => (avg ? rate((BigInt(avg) / HALF + 2n) * HALF) : "5.00");

/** Rate caps: pay once, and for the term the cap pays back what Morpho charges above the strike. */
export function CapDesk({ initialMarket }: { initialMarket: string | null }) {
  const { board } = useLive();
  const [picked, setPicked] = useState(initialMarket);
  const [text, setText] = useState("25,000");
  const [term, setTerm] = useState(30);
  const [typed, setTyped] = useState<string | null>(null);

  const row = board.rows.find((r) => r.id === picked) ?? board.rows[0] ?? null;
  const market = row?.id ?? "";
  const strikeText = typed ?? firstStrike(row?.avgBorrowApr);
  const notional = parseAmount(text);
  const strike = parsePct(strikeText);
  const ok = market && notional && notional > 0n && strike && strike > 0n && strike <= 5n * 10n ** 18n;
  const q = useEngine<CapQuote>(ok ? `/quote/cap?market=${market}&term=${term}&notional=${notional}&strike=${strike}` : null, 20_000);
  const quote = q.data;
  const model = quote && !quote.available ? quote.model : null;

  // a cap is priced off its pool's own rate, which a pool with nothing in it does not have: the caps contract then
  // answers NotReady, the same answer it gives while the average is still forming. The lock quote for the same pool
  // tells the two apart.
  const unready = !!quote && !quote.available && /NotReady|0x9488aaa6/.test(quote.reason ?? "");
  const lq = useEngine<LockQuote>(unready ? `/quote/lock?market=${market}&term=${term}&notional=${notional}` : null, 20_000);
  const dry = !!quote && !quote.available && (noLiquidity(quote.reason) || (unready && !!lq.data && !lq.data.available && noLiquidity(lq.data.reason)));

  let reason: string | null = null;
  if (!market) reason = "The rate board is not answering right now";
  else if (!ok) reason = "Enter a loan size and a cap";
  else if (!quote) reason = q.failed ? "The quote is not answering right now" : "Reading the quote";
  else if (!quote.available) reason = dry ? "This pool has no liquidity yet" : plainReason(quote.reason);

  return (
    <>
      <div className="desk">
        <div className="form">
          <WalletStep why="Imperion reads your Morpho loan from it to size the cap. Nothing moves until you confirm in your wallet." />
          <span className="mono hd2"><b>2</b>Your cap</span>
          <MarketSelect value={market} onChange={(id) => { setPicked(id); setTyped(null); }} />
          <Amount label="Loan size to cover" value={text} onChange={setText} />
          <Amount label="Never pay above" value={strikeText} onChange={setTyped} unit="% per annum" help="The cap pays what Morpho charges above this number, up to 25 points above it." />
          <Terms value={term} onChange={setTerm} />
          {dry ? <OpensWithLiquidity /> : null}
        <Action
            step="Cap it"
            label="Buy this cap"
            reason={reason}
            prepare={(wallet) => {
              if (!quote?.available || !quote.pool || !quote.cost) throw new Error("The quote has just changed. Wait a moment and try again.");
              const cost = BigInt(quote.cost);
              return imperion().prepareCap({ pool: quote.pool as `0x${string}`, notional: BigInt(quote.notional), strike: BigInt(quote.strike), maxCost: cost + cost / 50n + 1n, wallet });
            }}
          />
        </div>

        <div className="quote" aria-live="polite">
          <span className="mono hd2">{row ? marketName(row.collateral.symbol) : "Quote"}</span>
          <div className="ledger">
            <Row k="Morpho borrow rate now">{pct(quote?.todayApr ?? row?.borrowApr)}</Row>
            <Row k="6 hour average">{pct(quote?.avgApr ?? row?.avgBorrowApr)}</Row>
            <Row k="Your cap">{strike ? pct(strike) : "n/a"}</Row>
            <Row k="Covered up to">{strike && quote ? pct(strike + BigInt(quote.band)) : "n/a"}</Row>
            <Row k="Most it can pay">{quote?.maxPayout ?? model?.maxPayout ? `${usdg(quote?.maxPayout ?? model?.maxPayout)} USDG` : "n/a"}</Row>
            <Row k="Fee" off={!quote?.available}>{quote?.available ? `${usdg(quote.fee)} USDG` : "Set by the pool when it opens"}</Row>
          </div>
          <div className="get">
            {quote?.available ? (
              <>
                <span className="mono mute">Premium and fee, paid once</span>
                <div className="v">{usdg(quote.cost)}<small>USDG</small></div>
                <p className="get-n">Nothing else is ever owed. The most this cap can pay is set aside by the pool when you buy.</p>
              </>
            ) : (
              <>
                <span className="mono mute">Premium by the cap formula today</span>
                <div className="v">{model ? usdg(model.premium) : "n/a"}<small>USDG</small></div>
                <p className="get-n">The cap contract&apos;s formula on the 6 hour average rate, before any pool trades. It is not a price anyone can buy at: {dry ? "caps open when this market has liquidity." : "caps open when the contracts are live."}</p>
              </>
            )}
          </div>
        </div>
      </div>

      <section className="sec">
        <SecHead title="What it would pay" side={`${term} days, ${notional ? usdg(notional, 0) : "0"} USDG`} />
        {quote?.scenarios?.length ? (
          <div className="tbl-w">
            <table className="tbl">
              <thead><tr><th>If Morpho&apos;s average for the term is</th><th>You pay Morpho, net of the cap</th><th>The cap pays you</th></tr></thead>
              <tbody>
                {quote.scenarios.map((s, i) => {
                  const avg = BigInt(s.averageRate);
                  const net = strike && avg > strike ? (avg - strike > BigInt(quote.band) ? avg - BigInt(quote.band) : strike) : avg;
                  return (
                    <tr key={i}>
                      <td className="big">{pct(avg)}</td>
                      <td>{pct(net)}</td>
                      <td>{usdg(s.payout)} USDG</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="tbl-n">Four cases from the engine&apos;s cap quote: the average where it is now, at your cap, 5 points above it and at the top of the cover. The payout is arithmetic on the cap&apos;s terms, the same before and after launch.</p>
          </div>
        ) : (
          <p className="tbl-n">Enter a loan size and a cap to see what it pays at a few average rates.</p>
        )}
      </section>
    </>
  );
}
