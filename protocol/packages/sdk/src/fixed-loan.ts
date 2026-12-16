// A fixed-rate loan in one step: the arithmetic of a Morpho loan's health, exactly as Morpho computes it, and the
// shape of the ordered calls `Imperion.prepareFixedLoan` returns (approve, supply collateral, borrow, lock).
import { WAD, mulDivDown, mulDivUp, wMulDown, type MarketParams } from "./morpho.js";
import type { Tx } from "./client.js";

/** The scale of a Morpho oracle's price: collateral units to loan token units, times 1e36. */
export const ORACLE_PRICE_SCALE = 10n ** 36n;

/** The share of a market's liquidation LTV a new loan may open at: four fifths. A loan opened here still has a fifth
 *  of the way to go before Morpho could liquidate it. */
export const SAFE_LTV_SHARE = (8n * WAD) / 10n;

/** What `collateral` is worth in USDG units at the oracle's `price`, rounded down as Morpho does. */
export const collateralValue = (collateral: bigint, price: bigint) => mulDivDown(collateral, price, ORACLE_PRICE_SCALE);

/** The most Morpho itself lets this collateral owe: value x LLTV, both rounded down. Past it the loan is liquidated. */
export const maxBorrow = (collateral: bigint, price: bigint, lltv: bigint) => wMulDown(collateralValue(collateral, price), lltv);

/** The LTV a new loan may open at on a market with this LLTV. */
export const safeLtv = (lltv: bigint) => wMulDown(lltv, SAFE_LTV_SHARE);

/** The most this collateral may owe when a loan is opened here: value x the safe LTV, rounded down. */
export const safeBorrow = (collateral: bigint, price: bigint, lltv: bigint) => wMulDown(collateralValue(collateral, price), safeLtv(lltv));

/** A loan's LTV in WAD, rounded up (never flatters the loan). Null when the collateral is worth nothing. */
export function ltvOf(debt: bigint, collateral: bigint, price: bigint): bigint | null {
  const value = collateralValue(collateral, price);
  return value === 0n ? null : mulDivUp(debt, WAD, value);
}

/** The least collateral that lets `debt` sit at or under the safe LTV, rounded up. */
export function collateralFor(debt: bigint, price: bigint, lltv: bigint): bigint {
  if (price <= 0n || lltv <= 0n) throw new RangeError("the market has no price or no LLTV");
  return mulDivUp(mulDivUp(debt, WAD, safeLtv(lltv)), ORACLE_PRICE_SCALE, price);
}

/** How far the collateral's price can fall before Morpho could liquidate, in WAD (0.2 is 20%). Zero when already there. */
export function dropToLiquidation(ltv: bigint, lltv: bigint): bigint {
  return ltv >= lltv || lltv === 0n ? 0n : WAD - mulDivUp(ltv, WAD, lltv);
}

/** A little past a quoted rate, so a lock still goes through if the rate moves a touch: 1% of the rate plus 0.1
 *  point. `up` for the most a payer pays, down for the least a receiver gets. */
export function withSlip(rate: bigint, up: boolean): bigint {
  const tol = rate / 100n + 10n ** 15n;
  if (up) return rate + tol;
  return rate > tol ? rate - tol : 0n;
}

/** What a loan on a Morpho USDG market starts from (see `Imperion.readLoanMarket`). */
export interface LoanMarket {
  market: `0x${string}`;
  params: MarketParams;
  /** the oracle's price on Morpho's 1e36 scale */
  price: bigint;
  /** USDG the market can still lend */
  liquidity: bigint;
  /** collateral the wallet has posted on the market */
  posted: bigint;
  /** what the wallet owes, interest accrued to the block, rounded up */
  debt: bigint;
  /** collateral tokens in the wallet */
  held: bigint;
  /** USDG in the wallet */
  usdgHeld: bigint;
  /** the timestamp of the block all of this was read at */
  at: bigint;
}

export type FixedLoanStep = "approve" | "supplyCollateral" | "borrow" | "lock";

/** One unsigned call of a fixed loan, with the step it is. */
export interface FixedLoanCall extends Tx {
  step: FixedLoanStep;
}

export interface FixedLoanInput {
  /** the Morpho USDG market to borrow from */
  market: `0x${string}`;
  /** collateral to add now, in the collateral token's units (0 when enough is already posted) */
  collateral: bigint;
  /** USDG to borrow, in USDG units; the lock covers exactly this */
  borrow: bigint;
  /** 7, 30, 90 or 180 days (30 when absent) */
  term?: number | bigint;
  wallet: `0x${string}`;
  /** leave the lock out and borrow at Morpho's floating rate; the caller's choice, never a silent fallback */
  borrowOnly?: boolean;
  /** margin to post with the lock (the quote's initial margin when absent) */
  margin?: bigint;
  /** the most fixed rate to accept (a little above the quote when absent) */
  maxRate?: bigint;
  autoRoll?: boolean;
  deadline?: bigint;
}

export interface FixedLoan {
  market: `0x${string}`;
  params: MarketParams;
  /** days */
  term: number;
  collateral: { token: `0x${string}`; added: bigint; total: bigint; price: bigint; value: bigint };
  debt: { before: bigint; borrow: bigint; after: bigint };
  /** the loan's LTV once these calls have run, WAD */
  ltv: bigint;
  /** Morpho's liquidation LTV for the market, WAD */
  lltv: bigint;
  /** the LTV a new loan may open at, WAD */
  safeLtv: bigint;
  /** the most this wallet may owe on this collateral under the safe LTV, USDG units */
  safeBorrow: bigint;
  /** USDG the market can still lend */
  liquidity: bigint;
  /** Morpho's floating rate now and the term's interest if it never moved (null when the engine did not answer) */
  floating: { apr: bigint | null; cost: bigint | null };
  /** the lock: its real quote, or why there is none. Never an estimate. */
  lock: { available: boolean; reason: string | null; pool: `0x${string}` | null; rate: bigint | null; maxRate: bigint | null; fee: bigint | null; margin: bigint | null; cost: bigint | null };
  /** true when `calls` ends with the lock */
  fixed: boolean;
  /** the calls to send in order. Empty when the rate is not available and `borrowOnly` was not asked for. */
  calls: FixedLoanCall[];
}
