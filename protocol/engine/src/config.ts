// Engine settings, all from the environment. Contract addresses come either one by one (IMPERION_ENGINE, ...) or from an
// address file written by the deploy scripts (IMPERION_ADDRESSES_FILE=contracts/broadcast/mainnet.env).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rpcUrls } from "./chain/client.js";

export const ENGINE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
  return out;
}

const isAddr = (s: string | undefined): s is string => !!s && /^0x[0-9a-fA-F]{40}$/.test(s);

export const CONTRACT_KEYS = {
  timelock: "IMPERION_TIMELOCK",
  rates: "IMPERION_RATES",
  margin: "IMPERION_MARGIN",
  pools: "IMPERION_POOLS",
  swaps: "IMPERION_SWAPS",
  caps: "IMPERION_CAPS",
  orders: "IMPERION_ORDERS",
  lens: "IMPERION_LENS",
  splitter: "IMPERION_SPLITTER",
  burnPot: "IMPERION_BURN_POT",
} as const;

export type Contracts = { [K in keyof typeof CONTRACT_KEYS]: `0x${string}` | null } & { vaults: `0x${string}`[]; feeds: `0x${string}`[] };

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const file = env.IMPERION_ADDRESSES_FILE && existsSync(env.IMPERION_ADDRESSES_FILE) ? parseEnvFile(readFileSync(env.IMPERION_ADDRESSES_FILE, "utf8")) : {};
  const pick = (k: string) => {
    const v = env[k] || file[k];
    return isAddr(v) ? (v.toLowerCase() as `0x${string}`) : null;
  };
  const list = (k: string) => (env[k] || file[k] || "").split(",").map((s) => s.trim()).filter(isAddr).map((s) => s.toLowerCase() as `0x${string}`);
  const contracts = Object.fromEntries(Object.entries(CONTRACT_KEYS).map(([k, v]) => [k, pick(v)])) as unknown as Contracts;
  contracts.vaults = list("IMPERION_VAULTS");
  contracts.feeds = list("IMPERION_FEEDS");
  return {
    contracts,
    /** where the indexer starts on Imperion's own contracts (their deployment block) */
    startBlock: BigInt(env.IMPERION_START_BLOCK || file.IMPERION_START_BLOCK || "0"),
    dbPath: env.IMPERION_DB_PATH || join(ENGINE_DIR, "data", "imperion.sqlite"),
    port: Number(env.PORT || 8788),
    host: env.IMPERION_HOST || "0.0.0.0",
    pollMs: Math.max(1000, Number(env.IMPERION_POLL_MS || 5000)),
    keeperKey: env.IMPERION_KEEPER_KEY || "",
    botKey: env.IMPERION_BOT_KEY || "",
    /** history is kept for markets with at least this much USDG supplied (raw units); others are listed only */
    historyMinSupply: BigInt(env.IMPERION_HISTORY_MIN_SUPPLY || "1000000000"),
    /** "logs" replays every Morpho event; "sampled" reads past state instead, for nodes that refuse long log ranges */
    historyMode: env.IMPERION_HISTORY_MODE === "sampled" ? ("sampled" as const) : ("logs" as const),
    version: env.IMPERION_VERSION || "dev",
    /** the nodes, in order; keepers sign and send through the first, the same node everything else reads */
    rpcUrls: rpcUrls(env),
    /** USDG's address; only a rehearsal on a local chain sets it */
    usdg: env.IMPERION_USDG && isAddr(env.IMPERION_USDG) ? env.IMPERION_USDG.toLowerCase() : null,
  };
}

export type Config = ReturnType<typeof loadConfig>;
