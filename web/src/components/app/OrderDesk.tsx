"use client";
import { useState } from "react";
import { feeFor, initialMargin } from "imperion-sdk";
import { Action } from "@/components/Action";
import { useLive } from "@/components/Live";
import { Empty, SecHead } from "@/components/PageHead";
import { ConnectButton, useWallet, WalletStep } from "@/components/Wallet";
import { imperion, useEngine } from "@/lib/client";
import { dateShort, marketName, parseAmount, parsePct, pct, rate, usdg } from "@/lib/format";
import type { WalletPositions } from "@/lib/types";
import { Amount, Group, MarketSelect, Row, Terms } from "./Fields";

const FEE_RATE = 2n * 10n ** 15n; // the pools' starting fee: 0.2% a year
const TIP = 1_000_000n; // 1 USDG to whoever runs the order

/** A limit order: lock (or earn) only when the pool's rate reaches the number you name. */
export function OrderDesk({ now }: { now: number }) {
  const { board, deployed } = useLive();
  const w = useWallet();
  const [kind, setKind] = useState<"lock" | "earn">("lock");
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState("25,000");
  const [term, setTerm] = useState(30);
  const [typed, setTyped] = useState<string | null>(null);
  const [good, setGood] = useState(7);

  const row = board.rows.find((r) => r.id === picked) ?? board.rows[0] ?? null;
  const market = row?.id ?? "";
  const avg = row ? BigInt(kind === "lock" ? row.avgBorrowApr : row.avgSupplyApr) : null;
  const limitText = typed ?? (avg !== null ? rate(kind === "lock" ? avg - avg / 20n : avg + avg / 20n) : "4.00");
  const amount = parseAmount(text);
  const limit = parsePct(limitText);
  const seconds = BigInt(term) * 86_400n;
  const margin = amount ? initialMargin(amount, seconds) : 0n;
  const maxFee = amount ? feeFor(amount, FEE_RATE, seconds) * 2n : 0n;
  const held = kind === "lock" ? margin + maxFee + TIP : (amount ?? 0n) + TIP;
  const orders = useEngine<WalletPositions>(w.address ? `/wallet/${w.address}/positions` : null, 30_000);
  const mine = orders.data?.orders ?? [];

  let reason: string | null = null;
  if (!market) reason = "The rate board is not answering right now";
  else if (!amount || amount === 0n || !limit) reason = "Enter an amount and a limit rate";

  return (
    <>
      <div className="desk">
        <div className="form">
          <WalletStep why="Your orders are placed from it and filled to it. Nothing moves until you confirm in your wallet." />
          <span className="mono hd2"><b>2</b>Your order</span>
          <Group label="When the rate gets there">
            <span className="seg">
              <button type="button" className={kind === "lock" ? "on" : undefined} aria-pressed={kind === "lock"} onClick={() => { setKind("lock"); setTyped(null); }}>Lock my loan</button>
              <button type="button" className={kind === "earn" ? "on" : undefined} aria-pressed={kind === "earn"} onClick={() => { setKind("earn"); setTyped(null); }}>Earn fixed</button>
            </span>
          </Group>
          <MarketSelect value={market} onChange={(id) => { setPicked(id); setTyped(null); }} side={kind === "lock" ? "borrow" : "supply"} />
          <Amount label={kind === "lock" ? "Loan size" : "Deposit"} value={text} onChange={setText} />
          <Amount label={kind === "lock" ? "Lock at or below" : "Earn at or above"} value={limitText} onChange={setTyped} unit="% per annum" />
          <Terms value={term} onChange={setTerm} />
          <Group label="Keep the order open for">
            <span className="seg">
              {[1, 7, 30].map((d) => (
                <button key={d} type="button" className={d === good ? "on" : undefined} aria-pressed={d === good} onClick={() => setGood(d)}>{d}<small>{d === 1 ? "day" : "days"}</small></button>
              ))}
            </span>
          </Group>
        <Action
            step="Place it"
            label="Place the order"
            reason={reason}
            prepare={(wallet) => {
              if (!amount || !limit) throw new Error("no order");
              const a = imperion();
              return a.prepareOrder({ pool: a.poolId(market as `0x${string}`, kind === "lock" ? "borrow" : "supply", term), kind: kind === "lock" ? 0 : 1, payFixed: kind === "lock", notional: amount, margin: kind === "lock" ? margin : 0n, maxFee: kind === "lock" ? maxFee : 0n, limitRate: limit, tip: TIP, expiry: BigInt(Math.floor(Date.now() / 1000) + good * 86_400), wallet, linkLoan: kind === "lock" });
            }}
          />
        </div>

        <div className="quote" aria-live="polite">
          <span className="mono hd2">{row ? marketName(row.collateral.symbol) : "Order"}</span>
          <div className="ledger">
            <Row k={kind === "lock" ? "Borrow rate now" : "Supply rate now"}>{row ? pct(kind === "lock" ? row.borrowApr : row.supplyApr) : "n/a"}</Row>
            <Row k="6 hour average">{avg !== null ? pct(avg) : "n/a"}</Row>
            <Row k="Your limit">{limit ? pct(limit) : "n/a"}</Row>
            <Row k="From the average">{limit && avg !== null ? `${limit >= avg ? "+" : "-"}${rate(limit >= avg ? limit - avg : avg - limit)} points` : "n/a"}</Row>
            <Row k="Open until">{dateShort(now + good * 86_400)}</Row>
            {kind === "lock" ? <Row k="Margin for the lock">{amount ? `${usdg(margin)} USDG` : "n/a"}</Row> : <Row k="Goes into Morpho">The deposit less the fee</Row>}
            {kind === "lock" ? <Row k="Most fee you accept">{amount ? `${usdg(maxFee)} USDG` : "n/a"}</Row> : <Row k="Fee, taken from the deposit">0.20% a year, to start</Row>}
            <Row k="Tip to whoever runs it">{usdg(TIP)} USDG</Row>
          </div>
          <div className="get">
            <span className="mono mute">Held by the order until it runs or is cancelled</span>
            <div className="v">{amount ? usdg(held) : "n/a"}<small>USDG</small></div>
            <p className="get-n">{kind === "lock" ? "The margin, the most fee you accept and the tip. What the fee does not use comes back when the order runs." : "The deposit and the tip. Cancel at any time and all of it comes back."}</p>
          </div>
        </div>
      </div>

      <section className="sec">
        <SecHead title="Your orders" side={w.address ? "From the engine's index" : "Needs a wallet"} />
        {!w.address ? (
          <Empty label="Orders" title="Connect a wallet to see its orders.">
            <p>Orders are read from the chain by owner. Nothing is stored on this site.</p>
            <div className="ctas"><ConnectButton /></div>
          </Empty>
        ) : mine.length ? (
          <div className="tbl-w">
            <table className="tbl">
              <thead><tr><th>Order</th><th>Limit</th><th>Amount</th><th className="hide-s">Open until</th><th>State</th><th></th></tr></thead>
              <tbody>
                {mine.map((o) => (
                  <tr key={o.id}>
                    <td className="nm">{o.kind === 1 ? "Earn fixed" : "Lock"}<small>Order {o.id}</small></td>
                    <td className="big">{pct(o.limit_rate)}</td>
                    <td>{usdg(o.notional, 0)}</td>
                    <td className="hide-s">{dateShort(o.expiry)}</td>
                    <td>{o.status}</td>
                    <td>{o.status === "open" ? <Action label="Cancel" prepare={() => imperion().prepareCancelOrder(BigInt(o.id))} /> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty label="Orders" title={deployed ? "This wallet has no orders." : "No orders yet. Orders open when the contracts are live."}>
            <p>{deployed ? "Place one above and it appears here with its state." : "Until then nothing can be placed, so there is nothing to list."}</p>
          </Empty>
        )}
      </section>
    </>
  );
}
