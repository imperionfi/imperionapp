"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { CHAIN_HEX, connect as connectWallet, discoverWallets, ensureChain, isPhone, openWalletApp, type Eip1193, type WalletChoice } from "@/lib/chain";
import { shortAddr } from "@/lib/format";

interface WalletValue {
  address: `0x${string}` | null;
  chainOk: boolean;
  provider: Eip1193 | null;
  walletName: string | null;
  error: string | null;
  /** opens the wallet picker */
  connect(): Promise<void>;
  switchChain(): Promise<void>;
  disconnect(): void;
}

const Ctx = createContext<WalletValue>({ address: null, chainOk: false, provider: null, walletName: null, error: null, connect: async () => {}, switchChain: async () => {}, disconnect: () => {} });
export const useWallet = () => useContext(Ctx);

const REMEMBER = "imperion-wallet";

export function WalletProvider({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<`0x${string}` | null>(null);
  const [chainOk, setChainOk] = useState(false);
  const [provider, setProvider] = useState<Eip1193 | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<WalletChoice[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // The page never touches a wallet on load for a visitor who has not connected here: some wallets open a window on
  // any request. Only after a visitor has connected once (the wallet's id is remembered in this browser) does a
  // reload reconnect quietly, to that same wallet.
  useEffect(() => {
    let remembered: string | null = null;
    try {
      remembered = localStorage.getItem(REMEMBER);
    } catch {}
    if (!remembered) return;
    let alive = true;
    discoverWallets().then((list) => {
      if (!alive) return;
      const w = list.find((c) => c.provider && (c.id === remembered || remembered === "1"));
      if (!w?.provider) return;
      const p = w.provider;
      p.request({ method: "eth_accounts" })
        .then((a) => {
          const first = (a as string[])?.[0];
          if (!alive || !first) return;
          setProvider(p);
          setWalletName(w.name);
          setAddress(first as `0x${string}`);
          return p.request({ method: "eth_chainId" }).then((c) => alive && setChainOk(String(c).toLowerCase() === CHAIN_HEX));
        })
        .catch(() => {});
    });
    return () => {
      alive = false;
    };
  }, []);

  // follow account and network changes in the connected wallet
  useEffect(() => {
    if (!provider) return;
    const onAccounts = (a: unknown) => setAddress(((a as string[])?.[0] as `0x${string}`) ?? null);
    const onChain = (c: unknown) => setChainOk(String(c).toLowerCase() === CHAIN_HEX);
    provider.on?.("accountsChanged", onAccounts);
    provider.on?.("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, [provider]);

  const connect = useCallback(async () => {
    setError(null);
    setChoices(await discoverWallets());
  }, []);

  const pick = useCallback(async (c: WalletChoice) => {
    if (!c.provider) {
      openWalletApp(c.rdns);
      return;
    }
    setBusy(c.id);
    setError(null);
    const r = await connectWallet(c.provider, c.name);
    setBusy(null);
    setChoices(null);
    if (r.kind === "connected") {
      try {
        localStorage.setItem(REMEMBER, c.id);
      } catch {}
      setProvider(c.provider);
      setWalletName(c.name);
      setAddress(r.address);
      setChainOk(r.chainOk);
      if (!r.chainOk) setError(`${c.name} is not on Robinhood Chain. Press Switch, or use MetaMask or Rabby, which add it in one tap.`);
    } else if (r.kind === "error") setError(r.message);
  }, []);

  const switchChain = useCallback(async () => {
    if (!provider) return;
    setError(null);
    const ok = await ensureChain(provider).catch(() => false);
    setChainOk(ok);
    if (!ok) setError(`${walletName ?? "This wallet"} did not switch to Robinhood Chain. MetaMask and Rabby can add it in one tap.`);
  }, [provider, walletName]);

  const disconnect = useCallback(() => {
    try {
      localStorage.removeItem(REMEMBER);
    } catch {}
    setAddress(null);
    setProvider(null);
    setWalletName(null);
    setError(null);
  }, []);

  return (
    <Ctx.Provider value={{ address, chainOk, provider, walletName, error, connect, switchChain, disconnect }}>
      {children}
      {choices ? <Picker choices={choices} busy={busy} onPick={pick} onClose={() => (setChoices(null), setBusy(null))} /> : null}
    </Ctx.Provider>
  );
}

/** The wallet picker: every wallet installed in this browser, MetaMask first. */
function Picker({ choices, busy, onPick, onClose }: { choices: WalletChoice[]; busy: string | null; onPick: (c: WalletChoice) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [phone] = useState(() => isPhone());
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    box.current?.querySelector<HTMLButtonElement>(".wp-w")?.focus({ preventScroll: true });
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      html.style.overflow = prev;
    };
  }, [onClose]);
  return (
    <div className="wp" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="wp-box" role="dialog" aria-modal="true" aria-labelledby="wp-t" ref={box}>
        <div className="wp-hd">
          <h2 id="wp-t">Connect a wallet</h2>
          <button type="button" className="wp-x" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.3" /></svg>
          </button>
        </div>
        <ul className="wp-list">
          {choices.map((c) => (
            <li key={c.id}>
              <button type="button" className="wp-w" onClick={() => onPick(c)} disabled={busy !== null} data-wallet-choice={c.id}>
                {c.icon ? <img src={c.icon} alt="" width={30} height={30} /> : <span className="wp-ic" aria-hidden="true">{c.name.slice(0, 1)}</span>}
                <span className="wp-n">{c.name}</span>
                <span className="mono wp-s">{busy === c.id ? "Check your wallet" : c.provider ? "Installed" : phone ? "Open app" : "Get it"}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="wp-f">Imperion runs on Robinhood Chain. Your wallet signs every step; the site never holds a key.</p>
      </div>
    </div>
  );
}

/** Step one on every desk: a clear connect block before anything else, then a short line naming the wallet. */
export function WalletStep({ why }: { why: string }) {
  const w = useWallet();
  if (!w.address) {
    return (
      <div className="wstep">
        <span className="mono hd2"><b>1</b>Your wallet</span>
        <p className="wstep-t">Connect your wallet to start.</p>
        <p className="wstep-n">{why}</p>
        <button type="button" className="cta pri wstep-b" onClick={w.connect} data-wallet="connect">Connect wallet<i aria-hidden="true">→</i></button>
        {w.error ? <p className="err" role="alert">{w.error}</p> : null}
      </div>
    );
  }
  return (
    <div className="wstep on">
      <span className="mono hd2"><b>1</b>Your wallet</span>
      <div className="wstep-row">
        <span className="live-dot" aria-hidden="true"></span>
        <span className="wstep-a">{shortAddr(w.address)}</span>
        <span className="mono mute">{w.walletName ?? "Wallet"}{w.chainOk ? " · Robinhood Chain" : ""}</span>
        {w.chainOk ? null : <button type="button" className="cta pri" onClick={w.switchChain}>Switch to Robinhood Chain</button>}
        <button type="button" className="lnk wstep-d" onClick={w.disconnect}>Disconnect</button>
      </div>
      {w.error ? <p className="err" role="alert">{w.error}</p> : null}
    </div>
  );
}

/** The wallet button. Three states: connect, wrong network, connected (press to disconnect). */
export function ConnectButton({ primary = false }: { primary?: boolean }) {
  const w = useWallet();
  const cls = primary ? "cta pri" : "cta";
  if (w.address && !w.chainOk) {
    return <button className={cls} onClick={w.switchChain} data-wallet="switch">Switch to Robinhood Chain</button>;
  }
  if (w.address) {
    return <button className="cta" onClick={w.disconnect} title="Disconnect" data-wallet="connected"><span className="live-dot" aria-hidden="true"></span>{shortAddr(w.address)}</button>;
  }
  return (
    <>
      <button className={cls} onClick={w.connect} data-wallet="connect">Connect wallet</button>
      {w.error ? <p className="err" role="alert">{w.error}</p> : null}
    </>
  );
}
