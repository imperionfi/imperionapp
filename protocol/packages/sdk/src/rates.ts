// Reads a Morpho market's real rate from the chain: Morpho's stored state, its rate model's answer, and the interest
// accrued since Morpho's last update, all at one block. The same numbers RateOracle computes on chain.
import type { PublicClient } from "viem";
import { MorphoAbi, IrmAbi } from "./abis.js";
import { MORPHO } from "./addresses.js";
import { accrue, borrowIndex, supplyIndex, supplyRate, utilization, perYear, type MarketParams, type MarketState } from "./morpho.js";

export interface RateReading {
  id: `0x${string}`;
  block: bigint;
  timestamp: bigint;
  /** Morpho's state with interest accrued to this block */
  state: MarketState;
  borrowIndex: bigint;
  supplyIndex: bigint;
  /** the rate borrowers pay at this moment, per year, WAD */
  borrowApr: bigint;
  /** the rate lenders earn at this moment, per year, WAD (after Morpho's fee) */
  supplyApr: bigint;
  utilization: bigint;
}

type Reader = Pick<PublicClient, "readContract" | "getBlock">;

const asState = (r: readonly bigint[] | { totalSupplyAssets: bigint }): MarketState => {
  if (Array.isArray(r)) {
    const [a, b, c, d, e, f] = r as bigint[];
    return { totalSupplyAssets: a!, totalSupplyShares: b!, totalBorrowAssets: c!, totalBorrowShares: d!, lastUpdate: e!, fee: f! };
  }
  return r as unknown as MarketState;
};

const asParams = (r: unknown): MarketParams => {
  if (Array.isArray(r)) {
    const [loanToken, collateralToken, oracle, irm, lltv] = r as [`0x${string}`, `0x${string}`, `0x${string}`, `0x${string}`, bigint];
    return { loanToken, collateralToken, oracle, irm, lltv };
  }
  return r as MarketParams;
};

/** Morpho's parameters for a market id. */
export async function readParams(client: Pick<PublicClient, "readContract">, id: `0x${string}`, morpho: `0x${string}` = MORPHO.blue): Promise<MarketParams> {
  return asParams(await client.readContract({ address: morpho, abi: MorphoAbi, functionName: "idToMarketParams", args: [id] }));
}

/** One market's real rate now (or at `blockNumber`). Pass `params` when known to save a call. */
export async function readRate(client: Reader, id: `0x${string}`, opts: { params?: MarketParams; blockNumber?: bigint; morpho?: `0x${string}` } = {}): Promise<RateReading> {
  const morpho = opts.morpho ?? (MORPHO.blue as `0x${string}`);
  const block = await client.getBlock(opts.blockNumber === undefined ? { blockTag: "latest" } : { blockNumber: opts.blockNumber });
  const at = { blockNumber: block.number! };
  const p = opts.params ?? asParams(await client.readContract({ address: morpho, abi: MorphoAbi, functionName: "idToMarketParams", args: [id], ...at }));
  const stored = asState((await client.readContract({ address: morpho, abi: MorphoAbi, functionName: "market", args: [id], ...at })) as readonly bigint[]);
  const now = block.timestamp;
  let rate = 0n;
  if (now !== stored.lastUpdate && stored.totalBorrowAssets !== 0n) {
    rate = (await client.readContract({ address: p.irm, abi: IrmAbi, functionName: "borrowRateView", args: [p, stored], ...at })) as bigint;
  }
  const state = accrue(stored, rate, now);
  const spot = (await client.readContract({ address: p.irm, abi: IrmAbi, functionName: "borrowRateView", args: [p, state], ...at })) as bigint;
  return {
    id,
    block: block.number!,
    timestamp: now,
    state,
    borrowIndex: borrowIndex(state),
    supplyIndex: supplyIndex(state),
    borrowApr: perYear(spot),
    supplyApr: perYear(supplyRate(spot, state)),
    utilization: utilization(state),
  };
}
