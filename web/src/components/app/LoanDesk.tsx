"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { MARGIN_TOKENS, USDG, USDG_DECIMALS, collateralValue, dropToLiquidation, ltvOf, safeBorrow, safeLtv, sameAddress, type FixedLoanCall, type LoanMarket } from "imperion-sdk";
import { Action } from "@/components/Action";
import { useLive } from "@/components/Live";
import { useWallet, WalletStep } from "@/components/Wallet";
import { sendCalls, type CallProgress, type CallState } from "@/lib/chain";
import { imperion, useEngine } from "@/lib/client";
import { compact, dateShort, fixed, floored, noLiquidity, parseAmount, pct, plainReason, rate, usdg } from "@/lib/format";
import type { BoardRow, LockQuote } from "@/lib/types";
import { Amount, Field, Group, Row, Terms } from "./Fields";

/** USDG and the stock tokens, wherever a live Morpho USDG market takes them. */
const LISTED = [{ symbol: "USDG", token: USDG as string, decimals: USDG_DECIMALS }, ...MARGIN_TOKENS.map((t) => ({ symbol: t.symbol, token: t.token as string, decimals: t.decimals }))];

/** What a loan can be backed with here. First the collateral of every market Imperion has a rate pool for, largest
 *  market first as the board has them: those are the loans whose rate can be locked. Then USDG and the stock tokens,
 *  which borrow on Morpho today and lock once their market has a pool. */
function collateralOptions(rows: BoardRow[], pooled: string[]) {
  const out: { symbol: string; token: string; decimals: number; lockable: boolean }[] = [];
  for (const r of rows) if (r.collateral.symbol && pooled.includes(r.id.toLowerCase()) && !out.some((o) => sameAddress(o.token, r.collateral.token))) out.push({ symbol: r.collateral.symbol, token: r.collateral.token, decimals: r.collateral.decimals ?? 18, lockable: true });
  for (const b of LISTED) if (!out.some((o) => sameAddress(o.token, b.token))) out.push({ ...b, lockable: false });
  return out;
}
/** A first amount to post that makes a loan of a few hundred USDG: ten of a stock token, a thousand of a dollar token. */
const firstAmount = (lockable: boolean) => (lockable ? "1,000" : "10");

const free = (r: BoardRow) => BigInt(r.supplied) - BigInt(r.borrowed);
const STATE: Record<CallState, string> = { wait: "Waiting", sign: "Confirm in your wallet", chain: "On its way", done: "Done" };

/** A fixed-rate loan in one step: collateral, an amount and a term in; the calls a wallet sends out. Morpho's own
 *  figures decide the loan to value. The fixed rate is the engine's real quote, or the desk says there is none. */
export function LoanDesk({ initialMarket, pooled, now }: { initialMarket: string | null; pooled: string[]; now: number }) {
  const { board } = useLive();
  const w = useWallet();
  const options = collateralOptions(board.rows, pooled).map((c) => ({ ...c, rows: board.rows.filter((r) => sameAddress(r.collateral.token, c.token)).sort((a, b) => (free(b) > free(a) ? 1 : free(b) < free(a) ? -1 : 0)) }));
  const [symbol, setSymbol] = useState<string | null>(() => options.find((o) => o.rows.some((r) => r.id === initialMarket))?.symbol ?? null);
  const [picked, setPicked] = useState(initialMarket);
  const [collText, setCollText] = useState(() => firstAmount((options.find((o) => o.rows.some((r) => r.id === initialMarket)) ?? options.find((o) => o.rows.length))?.lockable ?? false));
  const [text, setText] = useState("500");
  const [term, setTerm] = useState(30);
  const [choice, setChoice] = useState<"wait" | "borrow">("wait");
  const [renew, setRenew] = useState(false);

  const opt = options.find((o) => o.symbol === symbol && o.rows.length) ?? options.find((o) => o.rows.length) ?? null;
  const row = opt?.rows.find((r) => r.id === picked) ?? opt?.rows[0] ?? null;
  const market = row?.id ?? "";
  const sym = opt?.symbol ?? "collateral";
  const dec = opt?.decimals ?? 18;
  const none = options.filter((o) => !o.rows.length).map((o) => o.symbol);

  // the market's price and what this wallet has there, straight from the chain, read again every 20 seconds
  const key = `${market}:${w.address ?? ""}`;
  const [chain, setChain] = useState<{ key: string; data: LoanMarket | null }>({ key: "", data: null });
  useEffect(() => {
    if (!market) return;
    let alive = true;
    const pull = () =>
      imperion()
        .readLoanMarket(market as `0x${string}`, w.address ?? undefined)
        .then((data) => alive && setChain({ key, data }))
        .catch(() => alive && setChain((o) => (o.key === key ? o : { key, data: null })));
    const first = setTimeout(pull, 120);
    const t = setInterval(pull, 20_000);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(t);
    };
  }, [market, w.address, key]);
  const read = chain.key === key;
  const lm = read ? chain.data : null;

  const add = parseAmount(collText, dec);
  const borrow = parseAmount(text);
  const q = useEngine<LockQuote>(market && borrow && borrow > 0n ? `/quote/lock?market=${market}&term=${term}&notional=${borrow}` : null, 20_000);
  const quote = q.data;
  const fixedReady = !!(quote?.available && quote.lockedRate && quote.fee && quote.pool);
  const borrowOnly = choice === "borrow";

  const total = lm && add !== null ? lm.posted + add : null;
  const value = lm && total !== null ? collateralValue(total, lm.price) : null;
  const owed = lm && borrow !== null ? lm.debt + borrow : null;
  const ltv = lm && total !== null && owed !== null ? ltvOf(owed, total, lm.price) : null;
  const lltv = lm?.params.lltv ?? (row ? BigInt(row.lltv) : null);
  const safe = lltv === null ? null : safeLtv(lltv);
  const allowed = lm && total !== null ? safeBorrow(total, lm.price, lm.params.lltv) : null;
  const room = lm && allowed !== null ? (allowed > lm.debt ? allowed - lm.debt : 0n) : null;
  const over = owed !== null && allowed !== null && owed > allowed;
  const margin = quote ? BigInt(quote.initialMargin) : null;
  const fee = fixedReady ? BigInt(quote!.fee!) : null;
  const inHand = borrow !== null && !borrowOnly && fixedReady && margin !== null && fee !== null ? borrow - margin - fee : borrow;

  let reason: string | null = null;
  if (!board.rows.length) reason = "The rate board is not answering right now";
  else if (!row) reason = "No live Morpho USDG market takes this collateral right now";
  else if (!lm) reason = read ? "The market's price is not answering right now" : "Reading the market";
  else if (add === null) reason = `Enter the ${sym} to post`;
  else if (!borrow || borrow === 0n) reason = "Enter an amount to borrow";
  else if (total === 0n) reason = `Enter the ${sym} to post`;
  else if (w.address && add > lm.held) reason = `This wallet holds ${fixed(lm.held, dec, 4)} ${sym}, less than that`;
  else if (over) reason = `That is past the safe loan to value. This collateral borrows up to ${floored(room ?? 0n, 6)} USDG`;
  else if (borrow > lm.liquidity) reason = `The market can lend ${floored(lm.liquidity, 6)} USDG right now`;
  else if (!borrowOnly && !quote) reason = q.failed ? "The quote is not answering right now" : "Reading the quote";
  else if (!borrowOnly && !fixedReady) reason = "The fixed rate is not available yet. This page asks again every 20 seconds";
  else if (!borrowOnly && inHand !== null && inHand <= 0n) reason = "The lock's margin is more than this loan. Borrow more, or pick a shorter term";

  // the steps: what the inputs will take before the wallet is asked, then the real calls and how each is going
  const inputs = `${key}:${add}:${borrow}:${term}:${borrowOnly}`;
  const [plan, setPlan] = useState<{ inputs: string; calls: FixedLoanCall[] } | null>(null);
  const [progress, setProgress] = useState<CallProgress | null>(null);
  const live = plan?.inputs === inputs ? plan.calls : null;
  const name = (c: { step: FixedLoanCall["step"]; usdg?: boolean }) =>
    c.step === "approve" ? (c.usdg ? "Approve USDG for the lock" : `Approve ${sym} for Morpho`) : c.step === "supplyCollateral" ? `Post ${fixed(add ?? 0n, dec, 4)} ${sym} on Morpho` : c.step === "borrow" ? `Borrow ${usdg(borrow ?? 0n)} USDG from Morpho` : `Lock ${usdg(borrow ?? 0n)} USDG at the fixed rate for ${term} days`;
  const steps: { text: string; note: string }[] = live
    ? live.map((c, i) => ({ text: name({ step: c.step, usdg: sameAddress(c.to, USDG) }), note: progress ? STATE[progress.states[i] ?? "wait"] : "Ready" }))
    : [
        ...(add && add > 0n ? [{ text: name({ step: "approve" }), note: "If needed" }, { text: name({ step: "supplyCollateral" }), note: "" }] : []),
        { text: name({ step: "borrow" }), note: "" },
        ...(borrowOnly ? [] : [{ text: name({ step: "approve", usdg: true }), note: "If needed" }, { text: name({ step: "lock" }), note: fixedReady ? "" : "When a rate is available" }]),
      ];

  const end = dateShort(now + term * 86_400);
  return (
    <div className="desk">
      <div className="form">
        <WalletStep why="Imperion reads what the wallet holds and owes on Morpho, so the loan fits. Nothing moves until you confirm in your wallet." />
        <span className="mono hd2"><b>2</b>Your loan</span>
        <Group label="Collateral" help={`${options.some((o) => o.lockable) ? `Imperion has a rate pool for ${options.filter((o) => o.lockable).map((o) => o.symbol).join(", ")}. ` : ""}${none.length ? `No live Morpho USDG market takes ${none.join(" or ")} as collateral today.` : "Each has a live Morpho USDG market."}`}>
          <span className="seg" data-loan="collateral">
            {options.map((o) => (
              <button key={o.symbol} type="button" className={o.symbol === opt?.symbol ? "on" : undefined} aria-pressed={o.symbol === opt?.symbol} disabled={!o.rows.length} onClick={() => (setSymbol(o.symbol), setPicked(null), o.symbol === opt?.symbol || setCollText(firstAmount(o.lockable)))}>{o.symbol}</button>
            ))}
          </span>
        </Group>
        {opt && opt.rows.length > 1 ? (
          <Field label="Morpho market" help={`${opt.rows.length} live markets take ${sym}. The one with the most USDG to lend comes first.`}>
            <select value={market} onChange={(e) => setPicked(e.target.value)} aria-label="Morpho market">
              {opt.rows.map((r) => (
                <option key={r.id} value={r.id}>{rate(r.borrowApr)}% now, liquidation at {rate(r.lltv, 1)}% LTV, {compact(free(r))} to lend</option>
              ))}
            </select>
            <span className="mono" aria-hidden="true">&darr;</span>
          </Field>
        ) : null}
        <Amount
          label={`${sym} to post`}
          unit={sym}
          value={collText}
          onChange={setCollText}
          help={
            lm && w.address ? (
              <>This wallet holds {fixed(lm.held, dec, 4)} {sym}{lm.posted > 0n ? ` and has ${fixed(lm.posted, dec, 4)} posted on this market already` : ""}. {lm.held > 0n ? <button type="button" className="lnk" onClick={() => setCollText(floored(lm.held, dec, 4))}>Use all of it</button> : null}</>
            ) : (
              "It is posted on Morpho in your own name and stays yours. Connect your wallet above to see what it holds."
            )
          }
        />
        <Amount
          label="Borrow"
          value={text}
          onChange={setText}
          help={
            room !== null && room > 0n ? (
              <>Up to {floored(room, 6)} USDG keeps this loan at a safe loan to value. <button type="button" className="lnk" onClick={() => setText(floored(room, 6))}>Use the most that is safe</button></>
            ) : lm?.debt ? (
              `This wallet already owes ${usdg(lm.debt)} USDG on this market, which counts.`
            ) : (
              "How much the collateral can borrow shows once it has a price."
            )
          }
        />
        <Terms value={term} onChange={setTerm} />
        {!fixedReady && quote ? (
          <div className="nr" role="status" data-loan="no-rate">
            <span className="mono">The fixed rate</span>
            <p className="nr-t">Not available yet.</p>
            <p className="nr-n">{plainReason(quote.reason)}. Borrowing on Morpho still works. Imperion shows a fixed rate only when a pool can give one.</p>
            <span className="nr-o">
              <button type="button" className={choice === "wait" ? "on" : undefined} aria-pressed={choice === "wait"} onClick={() => setChoice("wait")}>Wait for the rate</button>
              <button type="button" className={borrowOnly ? "on" : undefined} aria-pressed={borrowOnly} onClick={() => setChoice("borrow")}>Borrow only</button>
            </span>
            <p className="nr-n">{borrowOnly ? "You borrow now at Morpho's floating rate. When a rate is available, lock this loan on the lock desk." : "Nothing is sent. This page asks for the rate again every 20 seconds and opens the button when one comes back."}</p>
            {noLiquidity(quote.reason) ? <p className="nr-n" data-no-liquidity="">Rates open when this market has liquidity. Provide it and earn from every trade. <Link className="lnk" href="/liquidity">Provide liquidity</Link></p> : null}
          </div>
        ) : (
          <label className="field check">
            <span className="mono">At the end</span>
            <span className="in"><input type="checkbox" checked={renew} onChange={(e) => setRenew(e.target.checked)} disabled={borrowOnly} /><span>{borrowOnly ? <>Borrow only, at the floating rate. <button type="button" className="lnk" onClick={() => setChoice("wait")}>Lock the rate too</button></> : `Renew the lock for another ${term} days at the rate then, sized to the loan as it is`}</span></span>
          </label>
        )}
        <Action
          step="Sign once"
          label={borrowOnly ? "Borrow only" : "Borrow and lock"}
          reason={reason}
          needsDeploy={!borrowOnly}
          prepare={async (wallet) => {
            if (add === null || !borrow) throw new Error("Enter the loan first.");
            setProgress(null);
            const r = await imperion().prepareFixedLoan({ market: market as `0x${string}`, collateral: add, borrow, term, wallet, borrowOnly, autoRoll: renew });
            if (!r.calls.length) throw new Error("The fixed rate is not available yet. Nothing was sent.");
            setPlan({ inputs, calls: r.calls });
            return r.calls;
          }}
          send={(provider, wallet, txs) => sendCalls(provider, wallet, txs, setProgress)}
        >
          <div className="steps" data-loan="steps">
            <span className="mono">{progress?.mode === "batch" ? "One signature, sent together" : progress?.mode === "steps" ? "This wallet cannot batch, so it asks for each step" : "What your wallet will do, in order"}</span>
            <ol>
              {steps.map((s, i) => (
                <li key={i} data-state={live && progress ? progress.states[i] : undefined}><span>{s.text}</span>{s.note ? <small>{s.note}</small> : null}</li>
              ))}
            </ol>
            {progress ? null : <p className="act-why">A wallet that can batch calls signs once, and they run together or not at all. Any other wallet asks for each step in this order.</p>}
          </div>
        </Action>
      </div>

      <div className="quote" aria-live="polite">
        <span className="mono hd2">{row ? `${sym} / USDG` : "Loan"}</span>
        <div className="ledger">
          <Row k="Morpho borrow rate now">{pct(quote?.todayApr ?? row?.borrowApr)}</Row>
          <Row k="Collateral value">{value !== null ? `${usdg(value)} USDG` : "n/a"}</Row>
          <Row k="Loan to value">{ltv !== null ? pct(ltv, 1) : "n/a"}</Row>
          <Row k="Safe up to">{safe !== null ? pct(safe, 1) : "n/a"}</Row>
          <Row k="Morpho liquidates at">{lltv !== null ? pct(lltv, 1) : "n/a"}</Row>
          <Row k={`${sym} can fall`}>{ltv !== null && lltv !== null && !over ? `${pct(dropToLiquidation(ltv, lltv), 1)} before liquidation` : "n/a"}</Row>
          <Row k="Fixed rate" off={!fixedReady || borrowOnly}>{borrowOnly ? "Not locked" : fixedReady ? pct(quote!.lockedRate) : "Not available yet"}</Row>
          <Row k="Margin held by the lock" off={!fixedReady || borrowOnly}>{borrowOnly ? "None" : fixedReady && margin !== null ? `${usdg(margin)} USDG` : "Shown with the rate"}</Row>
          <Row k="Fee, paid once" off={!fixedReady || borrowOnly}>{borrowOnly ? "None" : fee !== null ? `${usdg(fee)} USDG` : "Shown with the rate"}</Row>
          <Row k="USDG in your wallet after">{inHand !== null && inHand > 0n ? `${usdg(inHand)} USDG` : "n/a"}</Row>
        </div>
        {ltv !== null && lltv !== null && safe !== null ? (
          <div className={`ltv${over ? " over" : ""}`} role="img" aria-label={`Loan to value ${pct(ltv, 1)}, safe up to ${pct(safe, 1)}, liquidation at ${pct(lltv, 1)}`} data-loan="ltv">
            <i style={{ ["--w" as string]: Math.min(1, Number((ltv * 1000n) / lltv) / 1000).toFixed(3) }}></i>
            <b style={{ ["--w" as string]: (Number((safe * 1000n) / lltv) / 1000).toFixed(3) }}></b>
          </div>
        ) : null}
        <div className="get">
          {fixedReady && !borrowOnly ? (
            <>
              <span className="mono mute">Interest and fee to {end}, fixed</span>
              <div className="v">{usdg(quote!.lockedCost)}<small>USDG</small></div>
              <p className="get-n">One figure, known on the first day, at {pct(quote!.lockedRate)} a year. At today&apos;s floating rate the same term would cost {usdg(quote!.costAtToday)} USDG, if that rate never moved.</p>
            </>
          ) : (
            <>
              <span className="mono mute">Interest to {end}, if the rate never moved</span>
              <div className="v">{quote?.costAtToday ? usdg(quote.costAtToday) : "n/a"}<small>USDG</small></div>
              <p className="get-n">A guess, because the rate floats. This is Morpho&apos;s rate today, not a fixed rate. A lock replaces it with one figure, fixed on the first day.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
