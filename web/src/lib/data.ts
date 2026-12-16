// Server-side reads from the engine. Never throws: a missing or slow engine gives the empty shape, and the page
// shows an empty state that says why.
import { cache } from "react";
import { connection } from "next/server";
import { EMPTY_BOARD, EMPTY_CONTRACTS, type Board, type Burns, type ContractsView, type Curve, type Health, type History, type Keeper, type KeeperWallet, type Lookback, type MarketList, type MarketView, type Pools, type Uptime, type Vaults } from "./types";

export const ENGINE_URL = (process.env.ENGINE_URL || "http://127.0.0.1:8788").replace(/\/$/, "");
const TIMEOUT_MS = 12_000;

/** One GET. `status` 0 means the engine did not answer at all. */
export async function engineTry<T>(path: string): Promise<{ status: number; body: T | null }> {
  try {
    const r = await fetch(ENGINE_URL + path, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) return { status: r.status, body: null };
    return { status: 200, body: (await r.json()) as T };
  } catch {
    return { status: 0, body: null };
  }
}

export async function engineGet<T>(path: string, fallback: T): Promise<T> {
  const r = await engineTry<T>(path);
  return r.body ?? fallback;
}

export const getBoard = cache(async (): Promise<Board> => {
  await connection();
  const b = await engineGet<Board>("/api/board", EMPTY_BOARD);
  return { ...EMPTY_BOARD, ...b, rows: Array.isArray(b.rows) ? b.rows : [] };
});

export const getContracts = cache(async (): Promise<ContractsView> => {
  await connection();
  const c = await engineGet<ContractsView>("/api/contracts", EMPTY_CONTRACTS);
  return { ...EMPTY_CONTRACTS, ...c, contracts: { ...EMPTY_CONTRACTS.contracts, ...(c.contracts || {}) } };
});

export const getMarkets = cache(() => engineGet<MarketList>("/api/markets", { count: 0, live: 0, markets: [] }));
export const getMarket = cache((id: string) => engineTry<MarketView>(`/api/markets/${id}`));
export const getHistory = cache((id: string, from: number) => engineGet<History>(`/api/markets/${id}/history?bucket=day&from=${from}`, { id, bucket: "day", points: [] }));
export const getLookback = cache((id: string, days: number) => engineGet<Lookback>(`/api/lookback?market=${id}&days=${days}`, { market: id, days, available: false }));
export const getCurve = cache((id: string) => engineGet<Curve | null>(`/api/curve?market=${id}`, null));
export const getPools = cache(() => engineGet<Pools>("/api/pools", { deployed: false, pools: [] }));
export const getVaults = cache(() => engineGet<Vaults>("/api/vaults", { deployed: false, vaults: [] }));
export const getBurns = cache(() => engineGet<Burns>("/api/burns", { deployed: false, token: null, burns: [] }));
export const getHealth = cache(() => engineGet<Health | null>("/api/health", null));
export const getUptime = cache(() => engineGet<Uptime | null>("/api/uptime?hours=24", null));
export const getKeepers = cache(() => engineGet<{ keepers: Keeper[]; wallets?: KeeperWallet[] }>("/api/keepers", { keepers: [], wallets: [] }));

/** The server's clock in unix seconds, read once per request by the page that needs it. */
export const clock = (): number => Math.floor(Date.now() / 1000);
