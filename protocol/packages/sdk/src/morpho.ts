// Morpho's own arithmetic, rewritten exactly in bigint, so a rate, an index or a loan read here is the number the
// contract itself would compute. Sources: Morpho's MathLib, SharesMathLib and MorphoBalancesLib.
import { encodeAbiParameters, keccak256 } from "viem";

export const WAD = 10n ** 18n;
export const YEAR = 365n * 86400n;
export const VIRTUAL_SHARES = 10n ** 6n;
export const VIRTUAL_ASSETS = 1n;

export interface MarketParams {
  loanToken: `0x${string}`;
  collateralToken: `0x${string}`;
  oracle: `0x${string}`;
  irm: `0x${string}`;
  lltv: bigint;
}

export interface MarketState {
  totalSupplyAssets: bigint;
  totalSupplyShares: bigint;
  totalBorrowAssets: bigint;
  totalBorrowShares: bigint;
  lastUpdate: bigint;
  fee: bigint;
}

/** A Morpho market's id: keccak256 of its ABI-encoded parameters. */
export function marketId(p: MarketParams): `0x${string}` {
  return keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" }],
      [p.loanToken, p.collateralToken, p.oracle, p.irm, p.lltv],
    ),
  );
}

export const mulDivDown = (x: bigint, y: bigint, d: bigint): bigint => (x * y) / d;
export const mulDivUp = (x: bigint, y: bigint, d: bigint): bigint => (x * y + (d - 1n)) / d;
export const wMulDown = (x: bigint, y: bigint): bigint => mulDivDown(x, y, WAD);

/** e^(x*n) - 1 to the third Taylor term, as Morpho compounds interest. */
export function wTaylorCompounded(x: bigint, n: bigint): bigint {
  const first = x * n;
  const second = mulDivDown(first, first, 2n * WAD);
  const third = mulDivDown(second, first, 3n * WAD);
  return first + second + third;
}

export const toSharesDown = (a: bigint, ta: bigint, ts: bigint) => mulDivDown(a, ts + VIRTUAL_SHARES, ta + VIRTUAL_ASSETS);
export const toSharesUp = (a: bigint, ta: bigint, ts: bigint) => mulDivUp(a, ts + VIRTUAL_SHARES, ta + VIRTUAL_ASSETS);
export const toAssetsDown = (s: bigint, ta: bigint, ts: bigint) => mulDivDown(s, ta + VIRTUAL_ASSETS, ts + VIRTUAL_SHARES);
export const toAssetsUp = (s: bigint, ta: bigint, ts: bigint) => mulDivUp(s, ta + VIRTUAL_ASSETS, ts + VIRTUAL_SHARES);

export const INDEX_SCALE = 10n ** 24n;

/** Morpho's state with interest accrued to `now`, given the per-second rate its rate model gives for the elapsed time. */
export function accrue(m: MarketState, ratePerSecond: bigint, now: bigint, hasIrm = true): MarketState {
  const elapsed = now - m.lastUpdate;
  const out = { ...m, lastUpdate: now };
  if (elapsed > 0n && m.totalBorrowAssets !== 0n && hasIrm) {
    const interest = wMulDown(m.totalBorrowAssets, wTaylorCompounded(ratePerSecond, elapsed));
    out.totalBorrowAssets += interest;
    out.totalSupplyAssets += interest;
    if (m.fee !== 0n) {
      const feeAmount = wMulDown(interest, m.fee);
      out.totalSupplyShares += toSharesDown(feeAmount, out.totalSupplyAssets - feeAmount, out.totalSupplyShares);
    }
  }
  return out;
}

/** The price of one borrow share, scaled so a market starts near 1e18. A loan grows exactly as this does. */
export const borrowIndex = (m: MarketState) => mulDivDown(m.totalBorrowAssets + VIRTUAL_ASSETS, INDEX_SCALE, m.totalBorrowShares + VIRTUAL_SHARES);
/** The price of one supply share, same scale. A deposit grows exactly as this does. */
export const supplyIndex = (m: MarketState) => mulDivDown(m.totalSupplyAssets + VIRTUAL_ASSETS, INDEX_SCALE, m.totalSupplyShares + VIRTUAL_SHARES);
/** Borrowed over supplied, in WAD. */
export const utilization = (m: MarketState) => (m.totalSupplyAssets === 0n ? 0n : mulDivDown(m.totalBorrowAssets, WAD, m.totalSupplyAssets));
/** What lenders earn per second when borrowers pay `borrowRate` per second. */
export const supplyRate = (borrowRate: bigint, m: MarketState) => wMulDown(wMulDown(borrowRate, utilization(m)), WAD - m.fee);
/** A per-second rate as a yearly rate (simple, 365 days), in WAD. */
export const perYear = (perSecond: bigint) => perSecond * YEAR;

/** A borrower's debt today from their borrow shares (rounded up, as Morpho charges on repay). */
export const debtOf = (borrowShares: bigint, m: MarketState) => toAssetsUp(borrowShares, m.totalBorrowAssets, m.totalBorrowShares);
/** A lender's deposit today from their supply shares (rounded down, as Morpho pays on withdraw). */
export const depositOf = (supplyShares: bigint, m: MarketState) => toAssetsDown(supplyShares, m.totalSupplyAssets, m.totalSupplyShares);

/** The yearly rate realized between two index readings `dt` seconds apart, simple, in WAD. Zero when the index fell. */
export function realizedRate(i0: bigint, i1: bigint, dt: bigint): bigint {
  if (dt <= 0n || i1 <= i0 || i0 === 0n) return 0n;
  return mulDivDown((i1 - i0) * WAD, YEAR, i0 * dt);
}
