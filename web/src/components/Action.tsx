"use client";
import { useState, type ReactNode } from "react";
import type { Tx } from "imperion-sdk";
import { sendAll, txError, EXPLORER_TX, type Eip1193 } from "@/lib/chain";
import { NOT_LIVE } from "@/lib/routes";
import { useLive } from "./Live";
import { useWallet } from "./Wallet";

/** One contract action. Before deployment, or while there is a reason it cannot run, the button is disabled and
 *  says why in a short plain line. Once live it asks for a wallet, prepares the unsigned transactions and hands
 *  them to the wallet to sign and send. `send` replaces how they are handed over (the loan desk sends them as one
 *  batch); `children` sit under the button in every state (the loan desk's list of steps). */
export function Action({ label, prepare, reason, needsDeploy = true, step, send, children }: { label: string; prepare?: (wallet: `0x${string}`) => Promise<Tx[]>; reason?: string | null; needsDeploy?: boolean; step?: string; send?: (provider: Eip1193, wallet: `0x${string}`, txs: Tx[]) => Promise<string[]>; children?: ReactNode }) {
  const { deployed } = useLive();
  const w = useWallet();
  const [phase, setPhase] = useState<string | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const head = step ? <span className="mono hd2 act-st"><b>3</b>{step}</span> : null;
  const why = needsDeploy && !deployed ? NOT_LIVE : reason || (!prepare ? NOT_LIVE : null);
  if (why) {
    return (
      <div className="act">
        {head}
        <button className="cta pri" disabled aria-disabled="true">{label}</button>
        <p className="act-why">{why}.</p>
        {children}
      </div>
    );
  }
  if (!w.address && step) {
    return (
      <div className="act">
        {head}
        <button className="cta pri" disabled aria-disabled="true">{label}</button>
        <p className="act-why">Connect your wallet in step 1 first.</p>
        {children}
      </div>
    );
  }
  if (!w.address) {
    return (
      <div className="act">
        {head}
        <button className="cta pri" onClick={w.connect} data-wallet="connect">Connect wallet</button>
        <p className="act-why">{w.error ?? `Then: ${label.toLowerCase()}.`}</p>
        {children}
      </div>
    );
  }
  if (!w.chainOk) {
    return (
      <div className="act">
        {head}
        <button className="cta pri" onClick={w.switchChain}>Switch to Robinhood Chain</button>
        <p className="act-why">Imperion runs on Robinhood Chain only.</p>
        {children}
      </div>
    );
  }
  const run = async () => {
    if (!w.provider || !w.address || !prepare) return;
    setBusy(true);
    setErr(null);
    setDone(null);
    try {
      setPhase("Preparing.");
      const txs = await prepare(w.address);
      if (txs.length === 0) throw new Error("There is nothing to send.");
      if (send) setPhase(null);
      setDone(send ? await send(w.provider, w.address, txs) : await sendAll(w.provider, w.address, txs, setPhase));
      setPhase(null);
    } catch (e) {
      setPhase(null);
      setErr(txError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="act">
        {head}
      <button className="cta pri" onClick={run} disabled={busy}>{label}</button>
      {phase ? <p className="act-why" aria-live="polite">{phase}</p> : null}
      {err ? <p className="err" role="alert">{err}</p> : null}
      {done ? <p className="act-why">Done. {done.map((h, i) => <a key={h} className="lnk" href={EXPLORER_TX + h} target="_blank" rel="noopener noreferrer">Transaction {i + 1}</a>)}</p> : null}
      {children}
    </div>
  );
}
