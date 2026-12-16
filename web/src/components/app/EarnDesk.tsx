"use client";
import { useState } from "react";
import { Action } from "@/components/Action";
import { WalletStep } from "@/components/Wallet";
import { useLive } from "@/components/Live";
import { imperion, slip, useEngine } from "@/lib/client";
import { dateLong, marketName, parseAmount, pct, noLiquidity, plainReason, usdg } from "@/lib/format";
import { NOT_LIVE } from "@/lib/routes";
import type { EarnQuote } from "@/lib/types";
import { Amount, MarketSelect, OpensWithLiquidity, Row, Terms } from "./Fields";

/** Earn a fixed rate: one USDG deposit into a Morpho market with its rate locked in the same transaction. */
export function EarnDesk({ initialMarket, now }: { initialMarket: string | null; now: number }) {
  const { board } = useLive();
  const [picked, setPicked] = useState(initialMarket);
  const [text, setText] = useState("10,000");
  const [term, setTerm] = useState(30);
  const [renew, setRenew] = useState(false);

  const row = board.rows.find((r) => r.id === picked) ?? board.rows[0] ?? null;
  const market = row?.id ?? "";
  const amount = parseAmount(text);
  const q = useEngine<EarnQuote>(market && amount && amount > 0n ? `/quote/earn?market=${market}&term=${term}&amount=${amount}` : null, 20_000);
  const quote = q.data;
  const end = dateLong(now + term * 86_400);

  const dry = !!quote && !quote.available && noLiquidity(quote.reason);

  let reason: string | null = null;
  if (!market) reason = "The rate board is not answering right now";
  else if (!amount || amount === 0n) reason = "Enter a deposit";
  else if (!quote) reason = q.failed ? "The quote is not answering right now" : "Reading the quote";
  else if (!quote.available) reason = plainReason(quote.reason);

  return (
    <div className="desk">
      <div className="form">
        <WalletStep why="Your USDG comes from it and your fixed rate is paid back to it. Nothing moves until you confirm in your wallet." />
          <span className="mono hd2"><b>2</b>Your deposit</span>
        <MarketSelect value={market} onChange={setPicked} side="supply" />
        <Amount label="Deposit" value={text} onChange={setText} help="Goes into the Morpho market above, less the fee. It never sits anywhere else." />
        <Terms value={term} onChange={setTerm} />
        <label className="field check">
          <span className="mono">At the end</span>
          <span className="in"><input type="checkbox" checked={renew} onChange={(e) => setRenew(e.target.checked)} /><span>Deposit everything again for another {term} days at the rate then</span></span>
        </label>
        {dry ? <OpensWithLiquidity /> : null}
        <Action
            step="Earn it"
          label="Deposit at a fixed rate"
          reason={reason}
          prepare={(wallet) => {
            if (!quote?.available || !quote.pool || !quote.fixedRate) throw new Error("The quote has just changed. Wait a moment and try again.");
            return imperion().prepareEarn({ pool: quote.pool as `0x${string}`, amount: BigInt(quote.amount), minRate: slip(BigInt(quote.fixedRate), false), wallet, autoRoll: renew });
          }}
        />
      </div>

      <div className="quote" aria-live="polite">
        <span className="mono hd2">{row ? marketName(row.collateral.symbol) : "Quote"}</span>
        <div className="ledger">
          <Row k="Morpho supply rate now">{pct(quote?.todaySupplyApr ?? row?.supplyApr)}</Row>
          <Row k="6 hour average">{pct(quote?.avgSupplyApr ?? row?.avgSupplyApr)}</Row>
          <Row k="Fixed rate" off={!quote?.available}>{quote?.available ? pct(quote.fixedRate) : dry ? "Opens with liquidity" : NOT_LIVE}</Row>
          <Row k="Fee, taken from the deposit" off={!quote?.available}>{quote?.available ? `${usdg(quote.fee)} USDG` : "0.20% a year, to start"}</Row>
          <Row k="Goes into Morpho" off={!quote?.available}>{quote?.available ? `${usdg(quote.deposit)} USDG` : "The deposit less the fee"}</Row>
          <Row k="Early exit">At the market rate, any time</Row>
        </div>
        <div className="get">
          {quote?.available ? (
            <>
              <span className="mono mute">You hold on {end}, exactly</span>
              <div className="v">{usdg(quote.atEnd)}<small>USDG</small></div>
              <p className="get-n">The deposit plus the fixed interest, whatever Morpho&apos;s rate does in between. At today&apos;s floating rate the same deposit would reach {usdg(quote.atTodayRate)} USDG.</p>
            </>
          ) : (
            <>
              <span className="mono mute">At today&apos;s rate, on {end}</span>
              <div className="v">{quote?.atTodayRate ? usdg(quote.atTodayRate) : "n/a"}<small>USDG</small></div>
              <p className="get-n">An estimate, because the rate floats.{quote?.model ? ` At the 6 hour average of ${pct(quote.model.fixedRate)} it would be ${usdg(quote.model.atEnd)} USDG, before the fee. That average is not a rate anyone can lock yet.` : ""}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
