// Plain EIP-1193 wallet access, no wallet SDK. The injected provider is read at the moment of the tap, never during
// render, so the server's HTML never bakes in a guess about the visitor's device. The site only hands prepared,
// unsigned transactions to the visitor's wallet; it holds no key and sends nothing itself.
import { ADD_CHAIN_PARAMS, CHAIN_ID, EXPLORER, gasWithRoom, type Tx } from "imperion-sdk";

export interface Eip1193 {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, fn: (...a: unknown[]) => void): void;
  removeListener?(event: string, fn: (...a: unknown[]) => void): void;
}

export const CHAIN_HEX = "0x" + CHAIN_ID.toString(16);
export const EXPLORER_TX = EXPLORER + "/tx/";
export const EXPLORER_ADDRESS = EXPLORER + "/address/";

export function injected(): Eip1193 | null {
  if (typeof window === "undefined") return null;
  return ((window as unknown as { ethereum?: Eip1193 }).ethereum ?? null) as Eip1193 | null;
}

/** A phone: a coarse pointer AND a phone user agent. Coarse alone would catch a touchscreen laptop. */
export function isPhone(): boolean {
  if (typeof window === "undefined") return false;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const ua = navigator.userAgent || "";
  return coarse && /Android|iPhone|iPod|Mobile|Windows Phone|webOS/i.test(ua);
}

/** The MetaMask app's in-app browser, opened on this exact page. */
export function metamaskDeepLink(loc: Pick<Location, "host" | "pathname" | "search" | "hash"> = window.location): string {
  return `https://metamask.app.link/dapp/${loc.host}${loc.pathname}${loc.search}${loc.hash}`;
}

export type ConnectResult = { kind: "connected"; address: `0x${string}`; chainOk: boolean } | { kind: "redirected" } | { kind: "error"; message: string };

/** Make sure the wallet is on Robinhood Chain, adding the network when the wallet does not know it. */
export async function ensureChain(p: Eip1193): Promise<boolean> {
  const id = (await p.request({ method: "eth_chainId" })) as string;
  if (id?.toLowerCase() === CHAIN_HEX) return true;
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] });
    return true;
  } catch (e) {
    const err = e as { code?: number; message?: string; data?: { originalError?: { code?: number } } };
    const code = err?.code ?? err?.data?.originalError?.code;
    if (code === 4902 || /unrecognized|not added|unknown chain/i.test(String(err?.message))) {
      await p.request({ method: "wallet_addEthereumChain", params: [ADD_CHAIN_PARAMS] });
      return true;
    }
    return false;
  }
}

/** One wallet the visitor can pick. A detected wallet carries its provider; MetaMask and Phantom are always offered,
 *  and when they are not installed the pick opens their app (phone) or download page (computer). */
export interface WalletChoice {
  id: string;
  name: string;
  icon: string | null;
  rdns: string | null;
  provider: Eip1193 | null;
}

type Announce = { info: { uuid: string; name: string; icon: string; rdns: string }; provider: Eip1193 };
const found = new Map<string, Announce>();
let listening = false;

const RANK: Record<string, number> = { "io.metamask": 0, "app.phantom": 1, "io.rabby": 2, "com.coinbase.wallet": 3 };
const rank = (rdns: string | null) => (rdns && rdns in RANK ? RANK[rdns]! : 9);

/** Every wallet installed in this browser, by EIP-6963 (each wallet announces itself), so one wallet that claims the
 *  shared window.ethereum slot no longer decides for the visitor. MetaMask first, then Phantom, Rabby, the rest. */
export async function discoverWallets(): Promise<WalletChoice[]> {
  if (typeof window === "undefined") return [];
  if (!listening) {
    listening = true;
    window.addEventListener("eip6963:announceProvider", (e) => {
      const d = (e as CustomEvent<Announce>).detail;
      if (d?.info?.uuid && d.provider) found.set(d.info.rdns || d.info.uuid, d);
    });
  }
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((r) => setTimeout(r, 160));
  const list: WalletChoice[] = [...found.values()].map((a) => ({ id: a.info.rdns || a.info.uuid, name: a.info.name, icon: a.info.icon || null, rdns: a.info.rdns || null, provider: a.provider }));
  // a wallet too old to announce itself still sits on window.ethereum
  const legacy = injected() as (Eip1193 & { isMetaMask?: boolean; isRabby?: boolean; isPhantom?: boolean; isCoinbaseWallet?: boolean }) | null;
  if (legacy && !list.some((w) => w.provider === legacy)) {
    const rdns = legacy.isRabby ? "io.rabby" : legacy.isPhantom ? "app.phantom" : legacy.isCoinbaseWallet ? "com.coinbase.wallet" : legacy.isMetaMask ? "io.metamask" : null;
    if (!rdns || !list.some((w) => w.rdns === rdns)) {
      const name = rdns === "io.rabby" ? "Rabby" : rdns === "app.phantom" ? "Phantom" : rdns === "com.coinbase.wallet" ? "Coinbase Wallet" : rdns === "io.metamask" ? "MetaMask" : "Browser wallet";
      list.push({ id: rdns ?? "injected", name, icon: null, rdns, provider: legacy });
    }
  }
  for (const [rdns, name] of [["io.metamask", "MetaMask"], ["app.phantom", "Phantom"]] as const) {
    if (!list.some((w) => w.rdns === rdns)) list.push({ id: rdns, name, icon: null, rdns, provider: null });
  }
  return list.sort((a, b) => rank(a.rdns) - rank(b.rdns) || Number(!a.provider) - Number(!b.provider) || a.name.localeCompare(b.name));
}

/** A wallet that is not installed here: its app on a phone (opened on this exact page), its download page on a computer. */
export function openWalletApp(rdns: string | null): void {
  const here = window.location.href;
  if (isPhone()) {
    window.location.href = rdns === "app.phantom" ? `https://phantom.app/ul/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(window.location.origin)}` : metamaskDeepLink();
    return;
  }
  window.open(rdns === "app.phantom" ? "https://phantom.com/download" : "https://metamask.io/download/", "_blank", "noopener");
}

/** Called from a tap on one wallet in the picker. */
export async function connect(p: Eip1193, name = "The wallet"): Promise<ConnectResult> {
  try {
    const accounts = (await p.request({ method: "eth_requestAccounts" })) as string[];
    const address = accounts?.[0] as `0x${string}` | undefined;
    if (!address) return { kind: "error", message: `${name} did not share an account.` };
    const chainOk = await ensureChain(p).catch(() => false);
    return { kind: "connected", address, chainOk };
  } catch (e) {
    const code = (e as { code?: number })?.code;
    return { kind: "error", message: code === 4001 ? "The request was declined in the wallet." : `${name} could not connect.` };
  }
}

const hex = (v: bigint) => "0x" + v.toString(16);

/** The gas limit for one call sent on its own: the wallet's own node estimates it now, after the calls before it have
 *  landed, and the SDK gives that room for a dearer block (an estimate made in the second Morpho last accrued the
 *  market is too little a second later; see `gasWithRoom`). When the node will not estimate, no limit is given and
 *  the wallet works it out as it always has. */
async function gasLimit(p: Eip1193, account: `0x${string}`, t: Tx): Promise<{ gas?: string }> {
  try {
    const est = BigInt((await p.request({ method: "eth_estimateGas", params: [{ from: account, to: t.to, data: t.data, value: hex(t.value) }] })) as string);
    return est > 0n ? { gas: hex(gasWithRoom(est)) } : {};
  } catch {
    return {};
  }
}

/** Hand prepared transactions to the wallet one by one, in order, waiting for each to be mined. The wallet signs
 *  and sends; the site never does. */
export async function sendAll(p: Eip1193, account: `0x${string}`, txs: Tx[], onStep: (s: string) => void): Promise<string[]> {
  const hashes: string[] = [];
  for (const [i, t] of txs.entries()) {
    const n = txs.length > 1 ? `Step ${i + 1} of ${txs.length}. ` : "";
    onStep(`${n}Confirm in your wallet.`);
    const hash = (await p.request({ method: "eth_sendTransaction", params: [{ from: account, to: t.to, data: t.data, value: hex(t.value), ...(await gasLimit(p, account, t)) }] })) as string;
    onStep(`${n}Waiting for Robinhood Chain.`);
    let mined: { status?: string } | null = null;
    for (let k = 0; k < 90 && !mined; k++) {
      await new Promise((r) => setTimeout(r, 1500));
      mined = (await p.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { status?: string } | null;
    }
    if (!mined) throw new Error("The transaction was sent but is not confirmed yet. Check your wallet.");
    if (mined.status !== "0x1") throw new Error("The transaction failed on chain. Nothing was changed.");
    hashes.push(hash);
  }
  return hashes;
}

export function txError(e: unknown): string {
  const m = String((e as { shortMessage?: string })?.shortMessage || (e as Error)?.message || e);
  if (/user rejected|denied|4001/i.test(m)) return "The transaction was declined in the wallet.";
  if (/insufficient funds/i.test(m)) return "Not enough ETH for gas.";
  if (/not deployed/i.test(m)) return "Imperion's contracts are not live yet.";
  return m.replace(/https?:\/\/\S+/g, "").slice(0, 180);
}

// ---------- several calls at once (EIP-5792) ----------

export type CallState = "wait" | "sign" | "chain" | "done";
/** How the calls are going: sent together under one signature, or one after another. One state per call. */
export interface CallProgress {
  mode: "batch" | "steps";
  states: CallState[];
}

/** Whether the wallet says it can send several calls as one on Robinhood Chain (`wallet_getCapabilities`). A wallet
 *  that does not know the method, or does not list the chain, cannot. */
export async function canBatch(p: Eip1193, account: `0x${string}`): Promise<boolean> {
  try {
    const caps = (await p.request({ method: "wallet_getCapabilities", params: [account, [CHAIN_HEX]] })) as Record<string, { atomic?: { status?: string }; atomicBatch?: { supported?: boolean } }> | null;
    const mine = Object.entries(caps ?? {}).find(([id]) => id.toLowerCase() === CHAIN_HEX)?.[1];
    return mine?.atomic?.status === "supported" || mine?.atomic?.status === "ready" || mine?.atomicBatch?.supported === true;
  } catch {
    return false;
  }
}

const declined = (e: unknown) => (e as { code?: number })?.code === 4001 || /user rejected|denied/i.test(String((e as Error)?.message));
// the wallet does not know the method, or will not batch on this chain or account: the same calls can still go one by one
const cannotBatch = (e: unknown) => [-32601, 4200, 5700, 5710, 5750, 5760].includes((e as { code?: number })?.code ?? 0) || /not supported|unsupported|does not exist|not available/i.test(String((e as Error)?.message));

async function mined(p: Eip1193, hash: string): Promise<void> {
  let r: { status?: string } | null = null;
  for (let k = 0; k < 90 && !r; k++) {
    await new Promise((res) => setTimeout(res, 1500));
    r = (await p.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { status?: string } | null;
  }
  if (!r) throw new Error("The transaction was sent but is not confirmed yet. Check your wallet.");
  if (r.status !== "0x1") throw new Error("The transaction failed on chain. Nothing was changed by it.");
}

/** Hand the calls to the wallet as one batch when it can (one signature, all or nothing), and otherwise one after
 *  another in the same order, each waited for. `on` hears every change. Returns the transaction hashes. */
export async function sendCalls(p: Eip1193, account: `0x${string}`, txs: Tx[], on: (s: CallProgress) => void): Promise<string[]> {
  const all = (state: CallState) => txs.map(() => state);
  if (txs.length > 1 && (await canBatch(p, account))) {
    on({ mode: "batch", states: all("sign") });
    let sent: unknown = null;
    try {
      sent = await p.request({ method: "wallet_sendCalls", params: [{ version: "2.0.0", from: account, chainId: CHAIN_HEX, atomicRequired: true, calls: txs.map((t) => ({ to: t.to, data: t.data, value: hex(t.value) })) }] });
    } catch (e) {
      if (declined(e) || !cannotBatch(e)) throw e;
    }
    if (sent) {
      const id = typeof sent === "string" ? sent : (sent as { id: string }).id;
      on({ mode: "batch", states: all("chain") });
      for (let k = 0; k < 120; k++) {
        await new Promise((res) => setTimeout(res, 1500));
        const st = (await p.request({ method: "wallet_getCallsStatus", params: [id] }).catch(() => null)) as { status?: number | string; receipts?: { transactionHash: string; status?: string }[] } | null;
        if (!st) continue;
        const code = typeof st.status === "number" ? st.status : st.status === "CONFIRMED" ? 200 : st.status === "PENDING" ? 100 : 500;
        if (code < 200) continue;
        if (code >= 300 || st.receipts?.some((r) => r.status !== undefined && r.status !== "0x1")) throw new Error("The batch failed on chain. Nothing was changed.");
        on({ mode: "batch", states: all("done") });
        return [...new Set((st.receipts ?? []).map((r) => r.transactionHash))];
      }
      throw new Error("The batch was sent but is not confirmed yet. Check your wallet.");
    }
  }
  const states = all("wait");
  const hashes: string[] = [];
  for (const [i, t] of txs.entries()) {
    states[i] = "sign";
    on({ mode: "steps", states: [...states] });
    const hash = (await p.request({ method: "eth_sendTransaction", params: [{ from: account, to: t.to, data: t.data, value: hex(t.value), ...(await gasLimit(p, account, t)) }] })) as string;
    states[i] = "chain";
    on({ mode: "steps", states: [...states] });
    await mined(p, hash);
    states[i] = "done";
    on({ mode: "steps", states: [...states] });
    hashes.push(hash);
  }
  return hashes;
}
