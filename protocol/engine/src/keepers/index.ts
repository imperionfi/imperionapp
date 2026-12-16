// Every keeper the engine can run. Each turns itself on only when its key and contract addresses are set:
//   IMPERION_KEEPER_KEY  the swap desk: poke, settle, liquidate, stop, orders, vault rebalancing
//   IMPERION_BOT_KEY     the burn keeper (sweeps the splitter, burns through the pot)
import { USDG } from "imperion-sdk";
import type { Engine } from "../engine.js";
import { makeSigner } from "./wallet.js";
import { pokeKeeper, settleKeeper, liquidationKeeper, stopKeeper, ordersKeeper, vaultKeeper } from "./desk.js";
import { burnKeeper } from "./burn.js";

export function installKeepers(engine: Engine): void {
  const c = engine.cfg.contracts;
  const url = engine.cfg.rpcUrls[0]!;
  const k = engine.cfg.keeperKey ? makeSigner(engine.cfg.keeperKey, engine.client, url) : null;
  if (k) engine.signers.push({ role: "keeper", address: k.address });
  engine.keepers.push(pokeKeeper(engine.client, k, c));
  engine.keepers.push(settleKeeper(engine.client, k, engine.db, c));
  engine.keepers.push(liquidationKeeper(engine.client, k, engine.db, c, (engine.cfg.usdg ?? USDG) as `0x${string}`));
  engine.keepers.push(stopKeeper(engine.client, k, engine.db, c));
  engine.keepers.push(ordersKeeper(engine.client, k, engine.db, c));
  engine.keepers.push(vaultKeeper(engine.client, k, c, (engine.cfg.usdg ?? USDG) as `0x${string}`));
  const bot = engine.cfg.botKey ? makeSigner(engine.cfg.botKey, engine.client, url) : null;
  if (bot) engine.signers.push({ role: "burn", address: bot.address });
  engine.keepers.push(burnKeeper(engine.client, bot, c.burnPot, c.splitter));
}
