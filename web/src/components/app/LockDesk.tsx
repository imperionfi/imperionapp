"use client";
import { useState } from "react";
import { Action } from "@/components/Action";
import { useLive } from "@/components/Live";
import { useWallet, WalletStep } from "@/components/Wallet";
import { imperion, slip, useEngine } from "@/lib/client";
import { dateShort, marketName, parseAmount, pct, noLiquidity, plainReason, usdg } from "@/lib/format";
import { NOT_LIVE } from "@/lib/routes";
import type { Loans, LockQuote } from "@/lib/types";
import { Amount, MarketSelect, OpensWithLiquidity, Row, Terms } from "./Fields";
import { Lookback } from "./Lookback";

/** Lock your rate: a Morpho market, a loan size (or the connected wallet's own loan) and a term, answered by the
 *  engine's lock quote. Real Morpho figures always; the locked rate once the pools are live. */
export function LockDesk({ initialMarket, now }: { initialMarket: string | null; now: number }) {
  const { board } = useLive();
  const w = useWallet();
  const [picked, setPicked] = useState(initialMarket);
  const [text, setText] = useState("25,000");
  const [term, setTerm] = useState(30);
  const [renew, setRenew] = useState(false);

  const row = board.rows.find((r) => r.id === picked) ?? board.rows[0] ?? null;
  const market = row?.id ?? "";
  const notional = parseAmount(text);
  const loans = useEngine<Loans>(w.address ? `/wallet/${w.address}/loans` : null, 20_000);
  const loan = loans.data?.loans.find((l) => l.market === market) ?? null;
  const q = useEngine<LockQuote>(market && notional && notional > 0n ? `/quote/lock?market=${market}&term=${term}&notional=${notional}` : null, 20_000);
  const quote = q.data;

  const dry = !!quote && !quote.available && noLiquidity(quote.reason);

  let reason: string | null = null;
  if (!market) reason = "The rate board is not answering right now";
  else if (!notional || notional === 0n) reason = "Enter a loan size";
  else if (!quote) reason = q.failed ? "The quote is not answering right now" : "Reading the quote";
  else if (!quote.available) reason = plainReason(quote.reason);
  else if (w.address && (!loan || BigInt(loan.debt) < notional)) reason = "A lock covers a real loan: this wallet owes less than this on the market";

  return (
    <>
      <div className="desk">
        <div className="form">
          <WalletStep why="Imperion reads your Morpho loan from it, so the lock fits what you owe. Nothing moves until you confirm in your wallet." />
          <span className="mono hd2"><b>2</b>Your loan</span>
          <MarketSelect value={market} onChange={setPicked} />
          <Amount
            label="Loan size"
            value={text}
            onChange={setText}
            help={
              loan ? (
                <>This wallet owes {usdg(loan.debt)} USDG here. <button type="button" className="lnk" onClick={() => setText(usdg(loan.debt))}>Use my loan</button></>
              ) : w.address ? (
                "This wallet has no loan on this market. You can still price any size."
              ) : (
                "Any size prices a lock. Connect your wallet above to size it to your own Morpho loan."
              )
            }
          />
          <Terms value={term} onChange={setTerm} />
          <label className="field check">
            <span className="mono">At the end</span>
            <span className="in"><input type="checkbox" checked={renew} onChange={(e) => setRenew(e.target.checked)} /><span>Renew for another {term} days at the rate then, sized to the loan as it is</span></span>
          </label>
          {dry ? <OpensWithLiquidity /> : null}
        <Action
            step="Lock it"
            label="Lock this rate"
            reason={reason}
            prepare={(wallet) => {
              if (!quote?.available || !quote.pool || !quote.lockedRate || !quote.fee) throw new Error("The quote has just changed. Wait a moment and try again.");
              return imperion().prepareLock({ pool: quote.pool as `0x${string}`, notional: BigInt(quote.notional), margin: BigInt(quote.initialMargin), maxFee: BigInt(quote.fee) * 2n, limitRate: slip(BigInt(quote.lockedRate), true), wallet, autoRoll: renew });
            }}
          />
        </div>

        <div className="quote" aria-live="polite">
          <span className="mono hd2">{row ? marketName(row.collateral.symbol) : "Quote"}</span>
          <div className="ledger">
            <Row k="Morpho borrow rate now">{pct(quote?.todayApr ?? row?.borrowApr)}</Row>
            <Row k="6 hour average">{pct(quote?.avgApr ?? row?.avgBorrowApr)}</Row>
            <Row k={`${term} days at today's rate`}>{quote?.costAtToday ? `${usdg(quote.costAtToday)} USDG` : "n/a"}</Row>
            <Row k="Margin to open">{quote ? `${usdg(quote.initialMargin)} USDG` : "n/a"}</Row>
            <Row k="Locked rate" off={!quote?.available}>{quote?.available ? pct(quote.lockedRate) : dry ? "Opens with liquidity" : NOT_LIVE}</Row>
            <Row k="Fee, paid once" off={!quote?.available}>{quote?.available ? `${usdg(quote.fee)} USDG` : "0.20% a year of the loan, to start"}</Row>
          </div>
          <div className="get">
            {quote?.available ? (
              <>
                <span className="mono mute">Interest and fee to {dateShort(now + term * 86_400)}, locked</span>
                <div className="v">{usdg(quote.lockedCost)}<small>USDG</small></div>
                <p className="get-n">{quote.saving && BigInt(quote.saving) < 0n ? `${usdg(-BigInt(quote.saving))} USDG more than today's rate, if today's rate never moved. That is the price of knowing.` : `${usdg(quote.saving ?? "0")} USDG less than the term at today's rate.`}</p>
              </>
            ) : (
              <>
                <span className="mono mute">Interest to {dateShort(now + term * 86_400)}, if the rate never moved</span>
                <div className="v">{quote?.costAtToday ? usdg(quote.costAtToday) : "n/a"}<small>USDG</small></div>
                <p className="get-n">A guess, because the rate floats. A lock replaces it with one figure, fixed on the first day.</p>
              </>
            )}
          </div>
        </div>
      </div>

      <section className="sec">
        <Lookback market={market} symbol={row?.collateral.symbol ?? null} days={term} />
      </section>
    </>
  );
}
