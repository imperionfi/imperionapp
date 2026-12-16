// A wallet's Morpho loans, read the way Morpho computes them: borrow shares times the borrow share price with interest
// accrued to the block, rounded up as Morpho charges on repay.
import type { PublicClient } from "viem";
import { MorphoAbi, IrmAbi } from "./abis.js";
import { MORPHO } from "./addresses.js";
import { accrue, debtOf, perYear, type MarketParams, type MarketState } from "./morpho.js";

export interface WalletLoan {
  market: `0x${string}`;
  borrowShares: bigint;
  /** owed now, USDG units */
  debt: bigint;
  /** collateral posted on Morpho, in the collateral token's units */
  collateral: bigint;
  /** Morpho's borrow rate at this moment, WAD a year */
  borrowApr: bigint;
}

type Reader = Pick<PublicClient, "multicall" | "getBlock">;

const asState = (r: unknown): MarketState => {
  const [a, b, c, d, e, f] = r as bigint[];
  return { totalSupplyAssets: a!, totalSupplyShares: b!, totalBorrowAssets: c!, totalBorrowShares: d!, lastUpdate: e!, fee: f! };
};

/** Every loan `wallet` has on the given markets (those with debt only), at one block. */
export async function readLoans(client: Reader, wallet: `0x${string}`, markets: { id: `0x${string}`; params: MarketParams }[], morpho: `0x${string}` = MORPHO.blue as `0x${string}`): Promise<WalletLoan[]> {
  if (markets.length === 0) return [];
  const block = await client.getBlock({ blockTag: "latest" });
  const at = { blockNumber: block.number! };
  const pos = (await client.multicall({ contracts: markets.map((m) => ({ address: morpho, abi: MorphoAbi, functionName: "position", args: [m.id, wallet] })) as never, allowFailure: false, ...at })) as unknown as [bigint, bigint, bigint][];
  const owing = markets.map((m, i) => ({ m, p: pos[i]! })).filter((x) => x.p[1] > 0n);
  if (owing.length === 0) return [];
  const states = ((await client.multicall({ contracts: owing.map((x) => ({ address: morpho, abi: MorphoAbi, functionName: "market", args: [x.m.id] })) as never, allowFailure: false, ...at })) as unknown[]).map(asState);
  const rates = (await client.multicall({ contracts: owing.map((x, i) => ({ address: x.m.params.irm, abi: IrmAbi, functionName: "borrowRateView", args: [x.m.params, states[i]] })) as never, allowFailure: true, ...at })) as { status: string; result?: bigint }[];
  const now = block.timestamp;
  const accrued = states.map((s, i) => accrue(s, rates[i]?.status === "success" ? rates[i]!.result! : 0n, now));
  const spot = (await client.multicall({ contracts: owing.map((x, i) => ({ address: x.m.params.irm, abi: IrmAbi, functionName: "borrowRateView", args: [x.m.params, accrued[i]] })) as never, allowFailure: true, ...at })) as { status: string; result?: bigint }[];
  return owing.map((x, i) => ({
    market: x.m.id,
    borrowShares: x.p[1],
    debt: debtOf(x.p[1], accrued[i]!),
    collateral: x.p[2],
    borrowApr: perYear(spot[i]?.status === "success" ? spot[i]!.result! : 0n),
  }));
}
