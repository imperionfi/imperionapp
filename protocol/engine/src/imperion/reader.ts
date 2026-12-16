// Reads Imperion's own contracts for the API: quotes come from the contracts themselves (eth_call), so what the API
// quotes is exactly what a transaction would get in that block. Before the contracts are deployed every quote answers
// `available: false` with the reason, next to the real Morpho figures that need no Imperion contract.
import { BaseError, ContractFunctionRevertedError, type PublicClient } from "viem";
import { ImperionLensAbi, RatePoolsAbi, ImperionSwapsAbi, ImperionCapsAbi, poolId, type Side } from "imperion-sdk";
import type { Contracts } from "../config.js";

export class NotAvailable extends Error {}

/** The revert reason of a failed call, by its error name where the ABI knows it. */
export function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r?.data?.errorName) return `${r.data.errorName}${r.data.args?.length ? `(${r.data.args.map(String).join(", ")})` : ""}`;
    if (r?.reason) return r.reason;
    return e.shortMessage.slice(0, 160);
  }
  return String((e as Error)?.message ?? e).slice(0, 160);
}

export class ImperionReader {
  constructor(private client: Pick<PublicClient, "readContract">, readonly c: Contracts) {}

  get deployed(): boolean {
    return !!(this.c.pools && this.c.swaps && this.c.lens);
  }

  pool(market: `0x${string}`, side: Side, term: bigint) {
    return poolId(market, side, term);
  }

  async read<T>(address: `0x${string}` | null, abi: readonly unknown[], functionName: string, args: unknown[] = []): Promise<T> {
    if (!address) throw new NotAvailable("Imperion's contracts are not deployed yet");
    return (await this.client.readContract({ address, abi: abi as never, functionName, args } as never)) as T;
  }

  lockQuote(market: `0x${string}`, term: bigint, wallet: `0x${string}` | null, notional: bigint) {
    return this.read<Record<string, unknown>>(this.c.lens, ImperionLensAbi, "lockQuote", [this.pool(market, "borrow", term), wallet ?? "0x0000000000000000000000000000000000000000", notional]);
  }

  earnQuote(market: `0x${string}`, term: bigint, amount: bigint) {
    return this.read<Record<string, bigint>>(this.c.lens, ImperionLensAbi, "earnQuote", [this.pool(market, "supply", term), amount]);
  }

  capQuote(market: `0x${string}`, term: bigint, notional: bigint, strike: bigint) {
    return this.read<Record<string, bigint>>(this.c.caps, ImperionCapsAbi, "quote", [this.pool(market, "borrow", term), notional, strike]);
  }

  poolView(id: `0x${string}`) {
    return this.read<Record<string, unknown>>(this.c.pools, RatePoolsAbi, "pool", [id]);
  }

  quote(id: `0x${string}`, payFixed: boolean, notional: bigint) {
    return this.read<readonly [bigint, bigint]>(this.c.pools, RatePoolsAbi, "quote", [id, payFixed, notional]);
  }

  position(id: bigint) {
    return this.read<Record<string, unknown>>(this.c.swaps, ImperionSwapsAbi, "position", [id]);
  }
}
