// A small model of Morpho's logs and reads for engine tests: markets are created, events appended, and getLogs answers
// like the real node, refusing spans over 10M blocks and results over a cap.
import { encodeAbiParameters, encodeEventTopics, type Log } from "viem";
import { MorphoAbi, MORPHO, USDG, marketId, accrue, toSharesDown, toSharesUp, toAssetsUp, WAD, YEAR, type MarketParams, type MarketState } from "imperion-sdk";
import type { RawLogArgs } from "../src/chain/client.js";

export const OTHER = "0x00000000000000000000000000000000000000aa" as const;
export const IRM = MORPHO.adaptiveCurveIrm as `0x${string}`;
let txn = 0;
const hash = () => `0x${(++txn).toString(16).padStart(64, "0")}` as `0x${string}`;

export function params(collateral: string, lltv = 915000000000000000n, loan: string = USDG): MarketParams {
  return { loanToken: loan as `0x${string}`, collateralToken: collateral as `0x${string}`, oracle: "0x00000000000000000000000000000000000000c1", irm: IRM, lltv };
}

export class FakeMorpho {
  logs: Log[] = [];
  head = 1000n;
  maxResults = 10_000;
  calls = 0;
  ts = new Map<bigint, bigint>();

  push(block: bigint, name: string, args: Record<string, unknown>) {
    const ev = MorphoAbi.find((x) => x.type === "event" && x.name === name)! as never as { inputs: { name: string; type: string; indexed?: boolean; components?: unknown }[] };
    const topics = encodeEventTopics({ abi: MorphoAbi, eventName: name as never, args: args as never });
    const data = encodeAbiParameters(ev.inputs.filter((i) => !i.indexed) as never, ev.inputs.filter((i) => !i.indexed).map((i) => args[i.name]) as never);
    this.logs.push({ address: MORPHO.blue, topics, data, blockNumber: block, logIndex: this.logs.length, transactionHash: hash(), blockHash: null, transactionIndex: 0, removed: false } as unknown as Log);
    if (block > this.head) this.head = block;
  }

  createMarket(block: bigint, p: MarketParams) {
    this.push(block, "CreateMarket", { id: marketId(p), marketParams: p });
    return marketId(p);
  }

  getLogs = async (a: RawLogArgs): Promise<Log[]> => {
    this.calls++;
    if (a.toBlock - a.fromBlock + 1n > 10_000_000n) throw new Error(`query spans ${a.toBlock - a.fromBlock + 1n} blocks, narrow the block range`);
    const t0 = (a.topics as (string | string[] | null)[] | undefined)?.[0];
    const t1 = (a.topics as (string | string[] | null)[] | undefined)?.[1];
    const match = (want: string | string[] | null | undefined, got: string | undefined) => !want || (Array.isArray(want) ? want.map((x) => x.toLowerCase()).includes(got!.toLowerCase()) : want.toLowerCase() === got?.toLowerCase());
    const out = this.logs.filter((l) => l.blockNumber! >= a.fromBlock && l.blockNumber! <= a.toBlock && match(t0, l.topics[0]) && match(t1, l.topics[1]));
    if (out.length > this.maxResults) throw new Error("logs matched by query exceeds limit of 10000");
    return out;
  };
}

export const WHO = "0x00000000000000000000000000000000000000ee";
export const tsOf = (b: bigint) => 1_790_000_000n + b / 10n; // ten blocks a second

/** Drives a market the way Morpho does and emits the same events, so the replay can be checked against the truth. */
export class Sim {
  s: MarketState = { totalSupplyAssets: 0n, totalSupplyShares: 0n, totalBorrowAssets: 0n, totalBorrowShares: 0n, lastUpdate: 0n, fee: 0n };
  rate = (5n * WAD) / 100n / YEAR;
  constructor(public f: FakeMorpho, public id: `0x${string}`, block: bigint) {
    this.s.lastUpdate = tsOf(block);
  }
  private acc(block: bigint) {
    const now = tsOf(block);
    if (now === this.s.lastUpdate) return;
    const before = this.s;
    const after = accrue(before, this.rate, now);
    const interest = after.totalBorrowAssets - before.totalBorrowAssets;
    const feeShares = after.totalSupplyShares - before.totalSupplyShares;
    this.s = after;
    this.f.push(block, "AccrueInterest", { id: this.id, prevBorrowRate: this.rate, interest, feeShares });
  }
  supply(block: bigint, assets: bigint) {
    this.acc(block);
    const shares = toSharesDown(assets, this.s.totalSupplyAssets, this.s.totalSupplyShares);
    this.s = { ...this.s, totalSupplyAssets: this.s.totalSupplyAssets + assets, totalSupplyShares: this.s.totalSupplyShares + shares };
    this.f.push(block, "Supply", { id: this.id, caller: WHO, onBehalf: WHO, assets, shares });
  }
  borrow(block: bigint, assets: bigint) {
    this.acc(block);
    const shares = toSharesUp(assets, this.s.totalBorrowAssets, this.s.totalBorrowShares);
    this.s = { ...this.s, totalBorrowAssets: this.s.totalBorrowAssets + assets, totalBorrowShares: this.s.totalBorrowShares + shares };
    this.f.push(block, "Borrow", { id: this.id, caller: WHO, onBehalf: WHO, receiver: WHO, assets, shares });
  }
  repay(block: bigint, shares: bigint) {
    this.acc(block);
    const assets = toAssetsUp(shares, this.s.totalBorrowAssets, this.s.totalBorrowShares);
    this.s = { ...this.s, totalBorrowShares: this.s.totalBorrowShares - shares, totalBorrowAssets: this.s.totalBorrowAssets > assets ? this.s.totalBorrowAssets - assets : 0n };
    this.f.push(block, "Repay", { id: this.id, caller: WHO, onBehalf: WHO, assets, shares });
  }
  setFee(block: bigint, fee: bigint) {
    this.acc(block);
    this.s = { ...this.s, fee };
    this.f.push(block, "SetFee", { id: this.id, newFee: fee });
  }
  badDebt(block: bigint, assets: bigint, shares: bigint) {
    this.acc(block);
    this.s = { ...this.s, totalBorrowAssets: this.s.totalBorrowAssets - assets, totalSupplyAssets: this.s.totalSupplyAssets - assets, totalBorrowShares: this.s.totalBorrowShares - shares };
    this.f.push(block, "Liquidate", { id: this.id, caller: WHO, borrower: WHO, repaidAssets: 0n, repaidShares: 0n, seizedAssets: 0n, badDebtAssets: assets, badDebtShares: shares });
  }
}

