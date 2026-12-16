// The engine's JSON shapes the site reads (docs/API.md). Amounts are decimal strings of raw units: USDG has 6
// decimals, rates and indices are WAD (1e18 = 100% a year).
export interface BoardRow {
  id: string;
  collateral: { token: string; symbol: string | null; decimals: number | null };
  lltv: string;
  irm: string;
  borrowApr: string;
  supplyApr: string;
  avgBorrowApr: string;
  avgSupplyApr: string;
  avgSpan: number;
  avgReady: boolean;
  utilization: string;
  supplied: string;
  borrowed: string;
  borrowIndex: string;
  supplyIndex: string;
  fee: string;
  realized: { day: string | null; week: string | null; month: string | null };
}

export interface Board {
  at: number | null;
  block: string | null;
  window: number | null;
  rows: BoardRow[];
}

export const EMPTY_BOARD: Board = { at: null, block: null, window: null, rows: [] };

export interface Market {
  id: string;
  loanToken: string;
  collateral: { token: string; symbol: string | null; name: string | null; decimals: number | null };
  oracle: string;
  irm: string;
  lltv: string;
  createdBlock: number;
  live: boolean;
  supplied: string;
  borrowed: string;
  utilization: string;
  fee: string;
}

export interface MarketView {
  market: Market;
  rate: BoardRow | null;
  history: { from: number | null; accruals: number };
}

export interface MarketList {
  count: number;
  live: number;
  markets: Market[];
}

export interface HistoryPoint {
  ts: number;
  borrowIndex: string;
  supplyIndex: string;
  rate: string;
  borrowed: string;
  supplied: string;
}

export interface History {
  id: string;
  bucket: string;
  points: HistoryPoint[];
}

export interface Lookback {
  market: string;
  days: number;
  available: boolean;
  /** true when the market's history is shorter than `days`: the figures cover `coveredDays` from `from` */
  partial?: boolean;
  coveredDays?: number;
  note?: string;
  reason?: string;
  from?: number;
  notional?: string;
  lockRate?: string;
  lockRateSource?: string;
  realizedApr?: string;
  floatingCost?: string;
  lockedCost?: string;
  saved?: string;
  path?: { ts: number; floating: string; locked: string }[];
}

export interface CurveSide {
  pool: string;
  rate: string;
  ready: boolean;
  at: number;
}

export interface Curve {
  market: string;
  deployed: boolean;
  average: { borrow: string | null; supply: string | null };
  terms: { days: number; borrow: CurveSide | null; supply: CurveSide | null }[];
}

export interface Pool {
  id: string;
  market: string;
  side: number;
  term: number;
  collateralSymbol: string | null;
  mid: string | null;
  ready: boolean;
  capacity: string | null;
  value: string | null;
  free: string | null;
  imbalance: string | null;
}

export interface Pools {
  deployed: boolean;
  pools: Pool[];
}

export interface LockQuote {
  market: string;
  term: number;
  wallet: string | null;
  debt: string | null;
  notional: string;
  todayApr: string | null;
  avgApr: string | null;
  costAtToday: string | null;
  initialMargin: string;
  available: boolean;
  reason?: string;
  pool?: string;
  lockedRate?: string;
  fee?: string;
  lockedCost?: string;
  saving?: string | null;
}

export interface EarnQuote {
  market: string;
  term: number;
  amount: string;
  todaySupplyApr: string | null;
  avgSupplyApr: string | null;
  atTodayRate?: string;
  available: boolean;
  reason?: string;
  pool?: string;
  fee?: string;
  deposit?: string;
  fixedRate?: string;
  atEnd?: string;
  model?: { fixedRate: string; atEnd: string; note: string } | null;
}

export interface CapQuote {
  market: string;
  term: number;
  notional: string;
  strike: string;
  band: string;
  todayApr: string | null;
  avgApr: string | null;
  available: boolean;
  reason?: string;
  pool?: string;
  forward?: string;
  vol?: string;
  premiumRate?: string;
  premium?: string;
  fee?: string;
  cost?: string;
  maxPayout?: string;
  model?: { forward: string; vol: string; premiumRate: string; premium: string; maxPayout: string; note: string } | null;
  scenarios: { averageRate: string; payout: string }[];
}

export interface Loan {
  market: string;
  borrowShares: string;
  debt: string;
  collateral: string;
  borrowApr: string;
  collateralSymbol: string | null;
}

export interface Loans {
  wallet: string;
  loans: Loan[];
}

export interface Position {
  kind: "swap" | "cap";
  id: number;
  owner: string;
  pool: string;
  pay_fixed: number | boolean | null;
  earn: number | boolean | null;
  notional: string;
  rate: string;
  fee: string | null;
  margin: string | null;
  opened_at: number;
  maturity: number;
  status: "open" | "ended";
  ended_how: number | null;
  payout: string | null;
  result: string | null;
}

export interface Order {
  id: number;
  owner: string;
  pool: string;
  kind: number;
  pay_fixed: number | boolean;
  notional: string;
  limit_rate: string;
  expiry: number;
  status: string;
}

export interface WalletPositions {
  wallet: string;
  positions: Position[];
  orders: Order[];
}

export interface VaultRow {
  vault: string;
  name: string;
  symbol: string;
  totalAssets: string;
  totalSupply: string;
  sharePrice: string;
  available: string;
  idleBps: number;
  depositsPaused: boolean;
  pastGrowth: { week: string | null; month: string | null };
  risk: { stressLoss: string };
  fees: { week: string | null; month: string | null };
  pools: { pool: string; weightBps: number; assets: string }[];
}

export interface Vaults {
  deployed: boolean;
  vaults: VaultRow[];
}

export interface Burn {
  n: number;
  tx: string;
  block: number;
  ts: number;
  caller: string;
  ethSpent: string;
  tokensBurned: string;
  onCurve: boolean;
}

export interface Burns {
  deployed: boolean;
  pot?: string | null;
  token: string | null;
  totalSupply?: string | null;
  potBalance?: string | null;
  totals?: { burned: string; ethSpent: string; burns: string; lastBurnAt: string | null; since: string | null };
  next?: { ethToSpend: string; at: string; ready: boolean; tokensHeld: string };
  burns: Burn[];
}

export interface KeeperWallet {
  roles: string[];
  address: string;
  ethWei: string | null;
  readAt: number | null;
  low: boolean | null;
}

export interface Keeper {
  name: string;
  on: boolean;
  everySeconds: number;
  lastRunAt: number | null;
  lastOkAt: number | null;
  lastDetail: string | null;
  lastError: string | null;
}

export interface Health {
  ok: boolean;
  engine: { startedAt: number | null; version: string; lastBoardAt: number | null; lastError: string | null };
  history: { throughBlock: string | null; chainHead: string | null; behindBlocks: string | null; caughtUp: boolean; lastError: string | null };
  markets: { usdg: number; live: number; tracked: number };
  keepers: Keeper[];
  stream: { clients: number };
}

export interface Uptime {
  at: number;
  hours: number;
  slotSeconds: number;
  since: number | null;
  everySeconds: number;
  rows: { kind: string; name: string; uptime: number | null; checks: number; slots: (number | null)[]; incidents: { from: number; to: number; checks: number }[] }[];
}

export interface ContractsView {
  chainId: number;
  deployed: boolean;
  contracts: {
    timelock: string | null;
    rates: string | null;
    margin: string | null;
    pools: string | null;
    swaps: string | null;
    caps: string | null;
    orders: string | null;
    lens: string | null;
    splitter: string | null;
    burnPot: string | null;
    vaults: string[];
    feeds: string[];
  };
  startBlock: string;
}

export const EMPTY_CONTRACTS: ContractsView = {
  chainId: 4663,
  deployed: false,
  contracts: { timelock: null, rates: null, margin: null, pools: null, swaps: null, caps: null, orders: null, lens: null, splitter: null, burnPot: null, vaults: [], feeds: [] },
  startBlock: "0",
};
