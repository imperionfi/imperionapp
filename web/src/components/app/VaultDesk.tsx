"use client";
import { useEffect, useState } from "react";
import { ImperionVaultAbi } from "imperion-sdk";
import { Action } from "@/components/Action";
import { useWallet, WalletStep } from "@/components/Wallet";
import { imperion } from "@/lib/client";
import { parseAmount, usdg } from "@/lib/format";
import { Amount, Field, Group, Row } from "./Fields";

type Addr = `0x${string}`;
const read = (vault: string, functionName: "maxWithdraw" | "maxRedeem" | "convertToShares" | "convertToAssets" | "balanceOf", arg: Addr | bigint) =>
  imperion().client.readContract({ address: vault as Addr, abi: ImperionVaultAbi, functionName, args: [arg] } as never) as Promise<bigint>;

/** What a wallet's shares are worth, and how much of it can leave now. Read again every 20 seconds. */
function useStake(vault: string | null, wallet: Addr | null) {
  const [v, setV] = useState<{ key: string; worth: bigint; free: bigint } | null>(null);
  const key = `${vault}:${wallet}`;
  useEffect(() => {
    if (!vault || !wallet) return;
    let alive = true;
    const pull = async () => {
      try {
        const [shares, free] = await Promise.all([read(vault, "balanceOf", wallet), read(vault, "maxWithdraw", wallet)]);
        const worth = shares > 0n ? await read(vault, "convertToAssets", shares) : 0n;
        if (alive) setV({ key, worth, free });
      } catch { /* the last reading stays */ }
    };
    pull();
    const t = setInterval(pull, 20_000);
    return () => { alive = false; clearInterval(t); };
  }, [vault, wallet, key]);
  return v?.key === key ? v : null;
}

/** Deposit USDG into a liquidity vault or take it out again, one per market. Before a vault exists the button says so. */
export function VaultDesk({ vaults }: { vaults: { vault: string; name: string }[] }) {
  const [text, setText] = useState("10,000");
  const [picked, setPicked] = useState<string | null>(null);
  const vault = vaults.find((v) => v.vault === picked)?.vault ?? vaults[0]?.vault ?? null;
  const amount = parseAmount(text);
  const [out, setOut] = useState(false);
  const w = useWallet();
  const stake = useStake(vault, w.address);

  const redeem = async (wallet: Addr) => {
    const [free, most] = await Promise.all([read(vault!, "maxWithdraw", wallet), read(vault!, "maxRedeem", wallet)]);
    const shares = amount! >= free ? most : await read(vault!, "convertToShares", amount!);
    if (shares === 0n) throw new Error("Nothing can leave the vault for this wallet right now.");
    return imperion().prepareVaultRedeem(vault as Addr, shares, wallet);
  };
  return (
    <div className="desk">
      <div className="form">
        <WalletStep why="Your USDG comes from it and the vault shares go back to it. Nothing moves until you confirm in your wallet." />
          <span className="mono hd2"><b>2</b>Provide liquidity</span>
        {vaults.length > 1 ? (
          <Field label="Vault" help="Each market has its own vault, spread across that market's pools for every term.">
            <select value={vault ?? ""} onChange={(e) => setPicked(e.target.value)} aria-label="Vault">
              {vaults.map((v) => <option key={v.vault} value={v.vault}>{v.name}</option>)}
            </select>
            <span className="mono" aria-hidden="true">&darr;</span>
          </Field>
        ) : null}
        <Group label="What to do">
          <span className="seg">
            <button type="button" className={out ? undefined : "on"} aria-pressed={!out} onClick={() => setOut(false)}>Deposit</button>
            <button type="button" className={out ? "on" : undefined} aria-pressed={out} onClick={() => setOut(true)}>Withdraw</button>
          </span>
        </Group>
        <Amount label={out ? "Withdraw" : "Deposit"} value={text} onChange={setText} help={out ? "Shares in, USDG out, up to what is free in the vault right now. An amount above that takes out all that can leave." : "USDG in, vault shares out. Shares are redeemed for USDG from what is free in the vault."} />
        <Action
            step="Confirm"
          label={out ? "Withdraw from the vault" : "Deposit into the vault"}
          reason={!vault ? "Opens when the vault is deployed" : !amount || amount === 0n ? "Enter an amount" : out && stake && stake.worth === 0n ? "This wallet holds no shares of this vault" : null}
          prepare={(wallet) => out ? redeem(wallet) : imperion().prepareVaultDeposit(vault as `0x${string}`, amount ?? 0n, wallet)}
        />
      </div>
      <div className="quote">
        <span className="mono hd2">What the vault does with it</span>
        <div className="ledger">
          {stake ? <Row k="Your shares are worth">{usdg(stake.worth)} USDG</Row> : null}
          {stake ? <Row k="You can withdraw now">{usdg(stake.free)} USDG</Row> : null}
          <Row k="Spread across">Its market&apos;s eight pools: 7, 30, 90 and 180 days, both sides</Row>
          <Row k="Kept idle for withdrawals">10% to start, never under 2%</Row>
          <Row k="Takes in">Swap fees and cap premiums</Row>
          <Row k="Also takes">The pools&apos; side of every swap</Row>
        </div>
      </div>
    </div>
  );
}
