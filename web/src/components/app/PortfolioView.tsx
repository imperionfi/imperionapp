"use client";
import Link from "next/link";
import { useState } from "react";
import { Action } from "@/components/Action";
import { useLive } from "@/components/Live";
import { Empty, SecHead } from "@/components/PageHead";
import { ConnectButton, useWallet } from "@/components/Wallet";
import { imperion, engine, slip, useEngine } from "@/lib/client";
import { dateShort, marketName, parseAmount, pct, shortAddr, usdg } from "@/lib/format";
import { Amount } from "./Fields";
import type { Loans, Position, WalletPositions } from "@/lib/types";

const ENDED = ["Closed", "Settled", "Stopped at the loss limit", "Liquidated"];
const kindOf = (p: Position) => (p.kind === "cap" ? "Rate cap" : p.earn ? "Fixed deposit" : p.pay_fixed ? "Lock" : "Receives fixed");

/** A wallet's Morpho loans (read from the chain by the engine) and its Imperion positions (from the engine's index). */
export function PortfolioView() {
  const { deployed, board } = useLive();
  const w = useWallet();
  const [typed, setTyped] = useState("");
  const [margin, setMargin] = useState<{ id: number; text: string } | null>(null);
  const now = Math.floor((board.at || 0));
  const looked = /^0x[0-9a-fA-F]{40}$/.test(typed.trim()) ? typed.trim().toLowerCase() : null;
  const address = looked ?? w.address?.toLowerCase() ?? null;
  const loans = useEngine<Loans>(address ? `/wallet/${address}/loans` : null, 30_000);
  const pos = useEngine<WalletPositions>(address ? `/wallet/${address}/positions` : null, 30_000);
  const own = !!w.address && address === w.address.toLowerCase();

  const close = async (p: Position, wallet: `0x${string}`) => {
    const live = await engine<{ live?: { close?: { unwindRate?: string } } }>(`/positions/${p.id}`);
    const unwind = BigInt(live.live?.close?.unwindRate ?? "0");
    return imperion().prepareClose(BigInt(p.id), slip(unwind, !p.pay_fixed), wallet);
  };

  return (
    <>
      <div className="desk">
        <div className="form">
          <span className="mono hd2">Whose portfolio</span>
          <label className="field">
            <span className="mono">Any Robinhood Chain address</span>
            <span className="in"><input value={typed} onChange={(e) => setTyped(e.target.value.slice(0, 42))} placeholder="0x" spellCheck={false} autoComplete="off" aria-label="An address to look up" style={{ fontFamily: "var(--mono)", fontSize: 15, letterSpacing: 0 }} /></span>
            <span className="help">Loans and positions are public on chain. Looking one up needs no wallet and signs nothing.</span>
          </label>
        </div>
        <div className="quote">
          <span className="mono hd2">Or your own</span>
          <p className="empty-t" style={{ marginTop: 12 }}>{w.address ? `Connected: ${shortAddr(w.address)}` : "Connect a wallet to see your loans and act on your positions."}</p>
          <div className="act"><ConnectButton primary /></div>
        </div>
      </div>

      <section className="sec">
        <SecHead title="Morpho loans" side={address ? shortAddr(address) : "No address yet"} />
        {!address ? (
          <Empty label="Loans" title="Enter an address or connect a wallet to read its Morpho loans."><p>The engine reads them from Morpho on Robinhood Chain at the latest block.</p></Empty>
        ) : !loans.data ? (
          <Empty label="Loans" title={loans.failed ? "The engine is not answering right now." : "Reading Morpho."} />
        ) : loans.data.loans.length ? (
          <div className="tbl-w">
            <table className="tbl">
              <thead><tr><th>Market</th><th>Owed now</th><th>Rate now</th><th></th></tr></thead>
              <tbody>
                {loans.data.loans.map((l) => (
                  <tr key={l.market}>
                    <td className="nm"><Link className="lnk" href={`/markets/${l.market}`}>{marketName(l.collateralSymbol)}</Link></td>
                    <td className="big">{usdg(l.debt)}</td>
                    <td>{pct(l.borrowApr)}</td>
                    <td><Link className="go" href={`/lock?market=${l.market}`}>Lock it <i>&rarr;</i></Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty label="Loans" title="This address has no USDG loan on any market on the rate board."><p>A lock needs a loan to cover. A fixed deposit and a cap do not.</p></Empty>
        )}
      </section>

      <section className="sec">
        <SecHead title="Imperion positions" side="Locks, deposits, caps" />
        {!address ? (
          <Empty label="Positions" title="Enter an address or connect a wallet to see its positions." />
        ) : pos.data?.positions.length ? (
          <div className="tbl-w">
            <table className="tbl">
              <thead><tr><th>Position</th><th>Rate</th><th>Amount</th><th className="hide-s">Ends</th><th>State</th><th></th></tr></thead>
              <tbody>
                {pos.data.positions.map((p) => (
                  <tr key={`${p.kind}-${p.id}`}>
                    <td className="nm">{kindOf(p)}<small>{p.kind === "cap" ? "Cap" : "Swap"} {p.id}</small></td>
                    <td className="big">{pct(p.rate)}</td>
                    <td>{usdg(p.notional, 0)}</td>
                    <td className="hide-s">{p.maturity ? dateShort(p.maturity) : "n/a"}</td>
                    <td>{p.status === "open" ? "Open" : ENDED[p.ended_how ?? 0] ?? "Ended"}</td>
                    <td>
                      {own && p.status === "open" && p.kind === "swap" ? (
                        <div className="manage">
                          {p.maturity && now >= p.maturity
                            ? <Action label="Settle" prepare={() => imperion().prepareSettle(BigInt(p.id))} />
                            : <Action label="Close" prepare={(wallet) => close(p, wallet)} />}
                          {p.earn ? null : <button type="button" className="go" aria-expanded={margin?.id === p.id} onClick={() => setMargin(margin?.id === p.id ? null : { id: p.id, text: "100" })}>Add margin</button>}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {own && margin ? (
              <div className="form margin-add">
                <span className="mono hd2">Add margin to swap {margin.id}</span>
                <Amount label="Margin to add" value={margin.text} onChange={(text) => setMargin({ id: margin.id, text })} help="It moves the swap away from liquidation and ends a running auction once the swap is back above maintenance. It comes back with the swap's result." />
                <Action label="Add this margin" reason={parseAmount(margin.text) ? null : "Enter an amount"} prepare={(wallet) => imperion().prepareAddMargin(BigInt(margin.id), parseAmount(margin.text) ?? 0n, wallet)} />
              </div>
            ) : null}
            {own ? (
              <div className="ctas" style={{ marginTop: 26 }}>
                <Action label="Claim what swaps credited" prepare={(wallet) => imperion().prepareClaim(wallet)} />
                <Action label="Claim cap payouts" prepare={(wallet) => imperion().prepareClaimCap(wallet)} />
              </div>
            ) : null}
          </div>
        ) : (
          <Empty label="Positions" title={!pos.data ? (pos.failed ? "The engine is not answering right now." : "Reading the index.") : deployed ? "This address has no Imperion positions." : "No positions yet. They appear here once the contracts are live."}>
            {pos.data ? <p>Every lock, fixed deposit and cap is a token the wallet holds. The engine lists them from the contracts&apos; own events, newest first.</p> : null}
          </Empty>
        )}
      </section>
    </>
  );
}
