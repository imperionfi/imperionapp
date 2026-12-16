// The burn keeper, checked every minute with the bot key (IMPERION_BOT_KEY), so a burn goes out as soon as it is due:
//   1. sweep the splitter at most every 30 minutes when there is anything to divide (ETH waiting there, a credit in
//      the launch escrow), and
//      at least once an hour anyway, since tax still on the launch curve cannot be seen before it is released
//   2. burn through the pot whenever the pot says it is ready (ImperionBurnPot.preview)
// Every decision about amounts and timing lives in the contracts; the keeper only calls them.
import { formatEther, parseAbi, type PublicClient } from "viem";
import { ImperionBurnPotAbi, ImperionSplitterAbi } from "imperion-sdk";
import type { Keeper } from "../engine.js";
import type { Signer } from "./wallet.js";

const SWEEP_EVERY = 30 * 60_000;
const ESCROW = parseAbi(["function balanceOf(address) view returns (uint256)"]);

export function burnKeeper(pub: PublicClient, bot: Signer | null, pot: string | null, splitter: string | null, everyMs = 60_000, now: () => number = () => Date.now()): Keeper & { lastSweepAt: number } {
  const k = {
    name: "burn",
    everyMs,
    on: !!bot && !!pot && !!splitter,
    lastSweepAt: 0,
    async run() {
      const p = pot as `0x${string}`;
      const s = splitter as `0x${string}`;
      const token = (await pub.readContract({ address: p, abi: ImperionBurnPotAbi, functionName: "token" })) as string;
      if (/^0x0+$/.test(token)) return { detail: "waiting: the token is not set in the pot yet" };
      const parts: string[] = [];
      const undivided = (await pub.readContract({ address: s, abi: ImperionSplitterAbi, functionName: "undivided" })) as bigint;
      const escrow = (await pub.readContract({ address: s, abi: ImperionSplitterAbi, functionName: "escrow" })) as `0x${string}`;
      const credited = (await pub.readContract({ address: escrow, abi: ESCROW, functionName: "balanceOf", args: [s] }).catch(() => 0n)) as bigint;
      const since = now() - k.lastSweepAt;
      const hourly = since > 3600_000;
      if (((undivided > 0n || credited > 0n) && since > SWEEP_EVERY) || hourly) {
        try {
          const r = await bot!.send(s, ImperionSplitterAbi as never, "sweep");
          parts.push(`sweep ${r!.hash}`);
        } catch (e) {
          parts.push(`sweep skipped: ${String((e as { shortMessage?: string }).shortMessage ?? e).slice(0, 80)}`);
        }
        k.lastSweepAt = now();
      }
      const [amount, nextAt, ready, tokens] = (await pub.readContract({ address: p, abi: ImperionBurnPotAbi, functionName: "preview" })) as readonly [bigint, bigint, boolean, bigint];
      if (ready) {
        const r = await bot!.send(p, ImperionBurnPotAbi as never, "burn", [0n]);
        parts.push(`burn ${r!.hash}: up to ${formatEther(amount)} ETH and ${tokens} held tokens`);
        return { detail: parts.join("; "), tx: r!.hash };
      }
      if (amount > 0n) parts.push(`pot holds ${formatEther(amount)} ETH, next burn from ${new Date(Number(nextAt) * 1000).toISOString()}`);
      return { detail: parts.join("; ") || "nothing to do" };
    },
  };
  return k;
}
