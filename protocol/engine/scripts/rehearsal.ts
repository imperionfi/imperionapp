// The whole of Imperion on a local copy of Robinhood Chain (anvil fork): the contracts deployed by the real deploy
// script and handed to the timelock, liquidity through each market's vault (whose targets already cover 7, 30, 90 and
// 180 days, with no timelock step), swaps at all four terms, an earn position, a cap and two limit orders, then the
// engine (indexer, API, keepers) run against it, a fixed-rate loan in one step built by the SDK (collateral, borrow,
// lock) and its borrow-only form on a market with no pool, a month passed and the keepers settling, then the rest of
// 180 days.
// Nothing is sent to the real chain: every transaction goes to the local fork, and the script refuses any other node.
//   cd engine && npx tsx scripts/rehearsal.ts        (needs anvil and forge in ~/.foundry/bin)
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, maxUint256, parseAbi, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { robinhoodChain, USDG, MORPHO, MARGIN_TOKENS, Imperion, Erc20Abi, MorphoAbi, ImperionSwapsAbi, ImperionVaultAbi, ImperionCapsAbi, ImperionOrdersAbi, RateOracleAbi, ImperionLensAbi, poolId, initialMargin, ltvOf, formatUsdg, formatRate, gasWithRoom, type FixedLoanCall } from "imperion-sdk";
import { Engine } from "../src/engine.js";
import { loadConfig, ENGINE_DIR } from "../src/config.js";
import { openDb } from "../src/db.js";
import { installKeepers } from "../src/keepers/index.js";

const PORT = 8555;
const RPC = `http://127.0.0.1:${PORT}`;
const FOUNDRY = join(process.env.HOME!, ".foundry", "bin");
const CONTRACTS = join(ENGINE_DIR, "..", "contracts");
const USDE = "0xc845da65a020ddca5f132efa8fea79676d8edfdea504226a4c01e7a9e34cddd6" as const;
const SYRUP = "0x919a9b6b94dae7c86620eaf7a08e597aae8a4c3a9e9c7671771fbaf62b6b61c7" as const;
const checks: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = "") => {
  checks.push([name, ok, detail]);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// every default in the engine points at the local fork too, never at the real chain
process.env.IMPERION_RPC_URL = RPC;
process.env.IMPERION_RPC_ONLY = "1";
let anvil: ChildProcess | null = null;
async function main() {
  if (!RPC.startsWith("http://127.0.0.1")) throw new Error("the rehearsal only ever talks to a local fork");
  anvil = spawn("nice", ["-n", "10", join(FOUNDRY, "anvil"), "--fork-url", "https://rpc.mainnet.chain.robinhood.com", "--port", String(PORT), "--silent"], { stdio: "ignore" });
  const pub = createPublicClient({ chain: robinhoodChain, transport: http(RPC) }) as PublicClient;
  for (let i = 0; i < 60; i++) {
    try {
      await pub.getChainId();
      break;
    } catch {
      await sleep(500);
    }
  }
  const rpc = (method: string, params: unknown[] = []) => pub.request({ method, params } as never);
  await rpc("anvil_mine", ["0x1"]); // so latest is an anvil block (the forked head has no blob field)
  check("local fork of Robinhood Chain", (await pub.getChainId()) === 4663);

  // fresh keys only (the well-known dev accounts carry code on the real chain)
  const keys = Object.fromEntries(["deployer", "admin", "guardian", "keeper", "alice", "lp", "bob", "carol"].map((n) => [n, generatePrivateKey()])) as Record<string, `0x${string}`>;
  const acct = Object.fromEntries(Object.entries(keys).map(([n, k]) => [n, privateKeyToAccount(k)]));
  for (const a of Object.values(acct)) await rpc("anvil_setBalance", [a.address, "0x56BC75E2D63100000"]);
  const wallet = (n: string) => createWalletClient({ chain: robinhoodChain, transport: http(RPC), account: acct[n]! });
  const send = async (n: string, address: `0x${string}`, abi: unknown, functionName: string, args: unknown[] = []) => {
    // gas as the SDK gives it: an estimate is for one block, and the next can cost more (packages/sdk/src/gas.ts)
    const gas = gasWithRoom(await pub.estimateContractGas({ account: acct[n]!.address, address, abi: abi as never, functionName, args } as never));
    const hash = await wallet(n).writeContract({ address, abi: abi as never, functionName, args, gas } as never);
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${functionName} reverted`);
    return r;
  };
  const read = <T>(address: `0x${string}`, abi: unknown, functionName: string, args: unknown[] = []) => pub.readContract({ address, abi: abi as never, functionName, args } as never) as Promise<T>;

  // deploy with the real script, then the admin accepts
  const out = join(CONTRACTS, "broadcast", "rehearsal.env");
  if (existsSync(out)) rmSync(out);
  const forge = (script: string, key: string, env: Record<string, string>) =>
    execFileSync("nice", ["-n", "10", join(FOUNDRY, "forge"), "script", script, "--rpc-url", RPC, "--private-key", key, "--broadcast", "--slow", "--threads", "3"], { cwd: CONTRACTS, env: { ...process.env, ...env }, stdio: "pipe", maxBuffer: 64 << 20 }).toString();
  forge("script/Deploy.s.sol:Deploy", keys.deployer!, { ADMIN: acct.admin!.address, GUARDIAN: acct.guardian!.address, MARKETS: `${USDE},${SYRUP}`, OUT: "broadcast/rehearsal.env" });
  const env = Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((l) => l.split("=") as [string, string]));
  forge("script/Deploy.s.sol:AcceptOwnership", keys.admin!, env);
  const c = { swaps: env.IMPERION_SWAPS as `0x${string}`, pools: env.IMPERION_POOLS as `0x${string}`, caps: env.IMPERION_CAPS as `0x${string}`, orders: env.IMPERION_ORDERS as `0x${string}`, vault: env.IMPERION_VAULTS!.split(",")[0] as `0x${string}`, vault2: env.IMPERION_VAULTS!.split(",")[1] as `0x${string}`, rates: env.IMPERION_RATES as `0x${string}`, lens: env.IMPERION_LENS as `0x${string}`, timelock: env.IMPERION_TIMELOCK as `0x${string}` };
  const owner = await read<string>(c.swaps, ImperionSwapsAbi, "owner");
  check("deployed and owned by the timelock", owner.toLowerCase() === c.timelock.toLowerCase(), c.swaps);

  // USDG for the rehearsal wallets, from a holder impersonated on the fork only
  await rpc("anvil_impersonateAccount", [MORPHO.blue]);
  await rpc("anvil_setBalance", [MORPHO.blue, "0x56BC75E2D63100000"]);
  const morphoWallet = createWalletClient({ chain: robinhoodChain, transport: http(RPC), account: MORPHO.blue as `0x${string}` });
  for (const n of ["lp", "alice", "keeper"]) {
    const h = await morphoWallet.writeContract({ address: USDG, abi: Erc20Abi, functionName: "transfer" as never, args: [acct[n]!.address, n === "lp" ? 3_000_000_000_000n : 500_000_000_000n] as never } as never);
    await pub.waitForTransactionReceipt({ hash: h });
  }
  await rpc("anvil_stopImpersonatingAccount", [MORPHO.blue]);

  // every market has its own vault, and its targets already cover the market's eight pools: no timelock step
  const DAYS = [7n, 30n, 90n, 180n];
  const usdePools = DAYS.flatMap((d) => [poolId(USDE, "borrow", d * 86_400n), poolId(USDE, "supply", d * 86_400n)]);
  const syrupPools = DAYS.flatMap((d) => [poolId(SYRUP, "borrow", d * 86_400n), poolId(SYRUP, "supply", d * 86_400n)]);
  const covers = async (v: `0x${string}`, want: string[]) => {
    const t = (await read<string[]>(v, ImperionVaultAbi, "targets")).map((x) => x.toLowerCase());
    return t.length === 8 && want.every((p) => t.includes(p));
  };
  check("each market's vault covers its 7, 30, 90 and 180 day pools from the deploy", (await covers(c.vault, usdePools)) && (await covers(c.vault2, syrupPools)), `${(await read<string>(c.vault, ImperionVaultAbi, "symbol"))}, ${(await read<string>(c.vault2, ImperionVaultAbi, "symbol"))}`);
  const borrow180 = poolId(USDE, "borrow", 180n * 86_400n);

  // the average needs time; then liquidity comes in through the vault
  await rpc("evm_increaseTime", ["0x1c20"]);
  await rpc("anvil_mine", ["0x1"]);
  for (const m of [USDE, SYRUP]) await send("keeper", c.rates, RateOracleAbi, "poke", [m]);
  for (const [v, amount] of [[c.vault, 1_500_000_000_000n], [c.vault2, 500_000_000_000n]] as const) {
    await send("lp", USDG, Erc20Abi, "approve", [v, maxUint256]);
    await send("lp", v, ImperionVaultAbi, "deposit", [amount, acct.lp!.address]);
    await send("lp", v, ImperionVaultAbi, "rebalance");
  }
  const borrow30 = poolId(USDE, "borrow", 30n * 86_400n);
  const supply30 = poolId(USDE, "supply", 30n * 86_400n);
  const shares = await Promise.all(usdePools.map((p) => read<bigint>(c.pools, parseAbi(["function sharesOf(bytes32,address) view returns (uint256)"]), "sharesOf", [p, c.vault])));
  check("vault liquidity placed in all eight pools of the market, from the first deposit", shares.every((x) => x > 0n));

  // alice: a swap paying the fixed rate, an earn position, a cap, and two limit orders
  const a = acct.alice!.address;
  for (const s of [c.swaps, c.caps, c.orders]) await send("alice", USDG, Erc20Abi, "approve", [s, maxUint256]);
  const quote = await read<{ lockedRate: bigint; fee: bigint; initialMargin: bigint }>(c.lens, ImperionLensAbi, "lockQuote", [borrow30, "0x0000000000000000000000000000000000000000", 200_000_000_000n]);
  check("lock quote from the deployed lens", quote.lockedRate > 0n, formatRate(quote.lockedRate));
  const now = async () => (await pub.getBlock()).timestamp;
  await send("alice", c.swaps, ImperionSwapsAbi, "open", [{ pool: borrow30, payFixed: true, notional: 200_000_000_000n, margin: 5_000_000_000n, limitRate: quote.lockedRate + 10n ** 15n, lossLimit: 0n, autoRoll: false, rollLimit: 0n, linkLoan: false, recipient: a, deadline: (await now()) + 600n }]);
  const earnQ = await read<{ atEnd: bigint; fixedRate: bigint }>(c.lens, ImperionLensAbi, "earnQuote", [supply30, 100_000_000_000n]);
  await send("alice", c.swaps, ImperionSwapsAbi, "openEarn", [{ pool: supply30, amount: 100_000_000_000n, minRate: 0n, autoRoll: false, rollLimit: 0n, recipient: a, deadline: (await now()) + 600n }]);
  await send("alice", c.caps, ImperionCapsAbi, "buy", [borrow30, 100_000_000_000n, 60_000_000_000_000_000n, 10_000_000_000n, a, (await now()) + 600n]);
  const order = (limit: bigint) => ({ owner: a, kind: 0, payFixed: true, linkLoan: false, autoRoll: false, expiry: Number((Date.now() / 1000) | 0) + 40 * 86_400, pool: borrow30, notional: 50_000_000_000n, margin: 1_500_000_000n, maxFee: 20_000_000n, limitRate: limit, rollLimit: 0n, lossLimit: 0n, tip: 1_000_000n });
  await send("alice", c.orders, ImperionOrdersAbi, "place", [order(quote.lockedRate + 10n ** 16n)]); // reachable now
  await send("alice", c.orders, ImperionOrdersAbi, "place", [order(quote.lockedRate / 2n)]); // not reachable
  // and swaps paying the fixed rate for 7, 90 and 180 days, straight after the deploy and the first deposit
  const quoted: string[] = [];
  for (const d of [7n, 90n, 180n]) {
    const pool = poolId(USDE, "borrow", d * 86_400n);
    const q = await read<{ lockedRate: bigint; fee: bigint; initialMargin: bigint; term: number }>(c.lens, ImperionLensAbi, "lockQuote", [pool, "0x0000000000000000000000000000000000000000", 100_000_000_000n]);
    if (!(q.lockedRate > 0n && BigInt(q.term) === d * 86_400n && q.initialMargin === initialMargin(100_000_000_000n, d * 86_400n))) throw new Error(`no ${d} day quote`);
    quoted.push(`${d}d ${formatRate(q.lockedRate)}`);
    await send("alice", c.swaps, ImperionSwapsAbi, "open", [{ pool, payFixed: true, notional: 100_000_000_000n, margin: q.initialMargin + 3_000_000_000n, limitRate: q.lockedRate + 10n ** 15n, lossLimit: 0n, autoRoll: false, rollLimit: 0n, linkLoan: false, recipient: a, deadline: (await now()) + 600n }]);
  }
  check("lock quotes from the deployed lens at 7, 90 and 180 days", quoted.length === 3, quoted.join(" "));
  check("swaps at all four terms, an earn position, a cap and two orders opened", (await read<bigint>(c.swaps, ImperionSwapsAbi, "nextId")) === 6n);

  // the engine against the fork, on a copy of the history database
  const dbFile = join(ENGINE_DIR, "data", "rehearsal.sqlite");
  const real = join(ENGINE_DIR, "data", "imperion.sqlite");
  for (const x of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) if (existsSync(x)) rmSync(x);
  if (existsSync(real)) {
    const src = openDb(real);
    src.pragma("wal_checkpoint(TRUNCATE)");
    src.close();
    copyFileSync(real, dbFile);
  }
  const cfg = loadConfig({ IMPERION_ADDRESSES_FILE: out, IMPERION_RPC_URL: RPC, IMPERION_RPC_ONLY: "1", IMPERION_KEEPER_KEY: keys.keeper!, IMPERION_DB_PATH: dbFile });
  cfg.port = 0;
  cfg.host = "127.0.0.1";
  const engine = new Engine({ cfg, client: pub, db: openDb(dbFile) });
  if (cfg.rpcUrls.length !== 1 || cfg.rpcUrls[0] !== RPC) throw new Error("the engine would reach a node other than the fork");
  installKeepers(engine);
  // anvil makes a block only per transaction, so nothing would ever be five blocks deep here
  engine.imperion.d.confirmations = 0n;
  engine.history.d.confirmations = 0n;
  await engine.discoverOnce();
  await engine.historyOnce(50);
  const n = await engine.imperion.step();
  const logs = await pub.request({ method: "eth_getLogs", params: [{ address: c.swaps, fromBlock: `0x${cfg.startBlock.toString(16)}`, toBlock: "latest" }] } as never) as unknown[];
  check("indexer read Imperion's events", n > 0, `${n} events, ${logs.length} from the swaps contract, start block ${cfg.startBlock}, cursor ${engine.imperion.cursor()}, head ${await pub.getBlockNumber()}, error ${engine.imperion.lastError}`);
  await engine.boardOnce();
  await engine.start({ api: true });
  const port = (engine.server!.address() as { port: number }).port;
  const get = async (p: string) => (await fetch(`http://127.0.0.1:${port}${p}`)).json() as Promise<any>;
  const pos = await get(`/api/wallet/${a}/positions`);
  check("indexer: the wallet's positions", pos.positions.length === 6, pos.positions.map((p: { kind: string; id: number }) => `${p.kind} ${p.id}`).join(", "));
  check("indexer: the wallet's orders", pos.orders.length === 2);
  const one = await get("/api/positions/1");
  check("live position figures", one.live?.equity !== undefined && one.live?.close !== null, one.live?.equity ? `equity ${formatUsdg(BigInt(one.live.equity))} USDG` : JSON.stringify(one).slice(0, 200));
  const pools = await get("/api/pools");
  check("pools with live figures: 7, 30, 90 and 180 days on both sides of two markets", pools.pools.length === 16 && pools.pools.some((p: { ready: boolean }) => p.ready) && pools.pools.filter((p: { term: number }) => p.term === 180 * 86_400).length === 4);
  const curve = await get(`/api/curve?market=${USDE}`);
  check("rate curve from the deployed pools, 180 days included", curve.deployed && curve.terms.length === 4 && curve.terms[1].borrow?.rate !== null && curve.terms[3].days === 180 && curve.terms[3].borrow?.rate !== null, curve.terms.map((t: { days: number; borrow: { rate: string } | null }) => `${t.days}d ${t.borrow?.rate ? formatRate(BigInt(t.borrow.rate)) : "-"}`).join(" "));
  const lq = await get(`/api/quote/lock?market=${USDE}&term=30&notional=100000000000`);
  check("lock quote through the API", lq.available === true, formatRate(BigInt(lq.lockedRate)));
  const cq = await get(`/api/quote/cap?market=${USDE}&term=30&notional=100000000000&strike=60000000000000000`);
  check("cap quote through the API", cq.available === true, `cost ${formatUsdg(BigInt(cq.cost))} USDG`);
  const eq = await get(`/api/quote/earn?market=${USDE}&term=30&amount=100000000000`);
  check("earn quote through the API", eq.available === true, `at end ${formatUsdg(BigInt(eq.atEnd))} USDG`);
  const every: string[] = [];
  let allAvailable = true;
  for (const d of [7, 30, 90, 180]) {
    const lq = await get(`/api/quote/lock?market=${USDE}&term=${d}&notional=100000000000`);
    const eqd = await get(`/api/quote/earn?market=${USDE}&term=${d}&amount=100000000000`);
    allAvailable &&= lq.available === true && eqd.available === true && lq.term === d * 86_400;
    every.push(`${d}d lock ${lq.lockedRate ? formatRate(BigInt(lq.lockedRate)) : "-"}`);
  }
  check("lock and earn quotes through the API at every term", allAvailable, every.join(", "));
  const vaults = await get("/api/vaults");
  check("vault data for both markets' vaults", vaults.vaults.length === 2 && BigInt(vaults.vaults[0].totalAssets) > 1_499_000_000_000n && vaults.vaults[0].pools.length === 8, `fees this week ${formatUsdg(BigInt(vaults.vaults[0].fees.week))} USDG`);

  // a fixed-rate loan in one step, built by the SDK against this engine and sent by a wallet with no loan and no USDG.
  // The collateral comes from Morpho's own holdings, moved on the fork only.
  const sdk = new Imperion({ engineUrl: `http://127.0.0.1:${port}/api`, client: pub });
  const b = acct.bob!.address;
  const usdeParams = await read<readonly [`0x${string}`, `0x${string}`, `0x${string}`, `0x${string}`, bigint]>(MORPHO.blue as `0x${string}`, MorphoAbi, "idToMarketParams", [USDE]);
  const nvda = MARGIN_TOKENS.find((t) => t.symbol === "NVDA")!.token;
  await rpc("anvil_impersonateAccount", [MORPHO.blue]);
  for (const [token, to, amount] of [[usdeParams[1], b, 20_000n * 10n ** 18n], [nvda, acct.carol!.address, 5n * 10n ** 18n]] as const) {
    const h = await morphoWallet.writeContract({ address: token, abi: Erc20Abi, functionName: "transfer" as never, args: [to, amount] as never } as never);
    await pub.waitForTransactionReceipt({ hash: h });
  }
  await rpc("anvil_stopImpersonatingAccount", [MORPHO.blue]);
  // The calls one by one, as a wallet that cannot batch sends them: each is given the SDK's gas limit (gasFor), asked
  // for only after the call before it has landed. With `hardest`, the lock is put through the worst a real wallet can
  // meet: every earlier call lands in one second, the lock is estimated in that same second (Morpho has just accrued
  // the market, so Imperion's reads of it are at their cheapest), and it is mined once the rate oracle's next observation
  // is due, which is the dearest block it can land in. Sent with the bare estimate it runs out of gas there.
  const obsAbi = parseAbi(["struct Obs { uint40 t; uint104 borrowIndex; uint104 supplyIndex; }", "function observation(bytes32,uint256) view returns (Obs)", "function observationCount(bytes32) view returns (uint256)"]);
  const setNext = (t: bigint) => rpc("evm_setNextBlockTimestamp", [`0x${t.toString(16)}`]);
  const sendCalls = async (n: string, calls: FixedLoanCall[], hardest: `0x${string}` | null = null) => {
    const from = acct[n]!.address;
    const second = (await pub.getBlock()).timestamp + 1n;
    let lock: { estimate: bigint; limit: bigint; used: bigint; later: bigint } | null = null;
    for (const call of calls) {
      const pin = hardest !== null;
      if (pin) await setNext(second);
      const gas = await sdk.gasFor(call, from);
      let minedAt = second;
      if (pin && call.step === "lock") {
        const count = await read<bigint>(c.rates, obsAbi, "observationCount", [hardest]);
        const due = BigInt((await read<{ t: number }>(c.rates, obsAbi, "observation", [hardest, count - 1n])).t) + 450n; // a 48th of the 6 hour window
        minedAt = due > second ? due : second + 1n;
      }
      if (pin) await setNext(minedAt);
      const hash = await wallet(n).sendTransaction({ to: call.to, data: call.data, value: call.value, gas } as never);
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== "success") {
        // say why: the same call again as a read, at the block it failed in
        const why = await pub.call({ account: from, to: call.to, data: call.data, blockNumber: r.blockNumber - 1n }).then(() => "no reason on replay", (e: Error) => e.message.replace(/\s+/g, " ").slice(0, 300));
        throw new Error(`${call.step} reverted (used ${r.gasUsed} of ${gas} gas): ${why}`);
      }
      if (pin && call.step === "lock") lock = { estimate: ((gas - 60_000n) * 4n) / 5n, limit: gas, used: r.gasUsed, later: minedAt - second };
    }
    return lock;
  };
  const swapsBefore = await read<bigint>(c.swaps, ImperionSwapsAbi, "nextId");
  const loan = await sdk.prepareFixedLoan({ market: USDE, collateral: 10_000n * 10n ** 18n, borrow: 5_000_000_000n, term: 30, wallet: b });
  check("fixed loan: the SDK returns approve, supplyCollateral, borrow, approve, lock with a real quote", loan.fixed && loan.calls.map((x) => x.step).join(",") === "approve,supplyCollateral,borrow,approve,lock" && loan.lock.rate !== null && loan.lock.rate > 0n, `${formatRate(loan.lock.rate ?? 0n)} fixed, LTV ${formatRate(loan.ltv)} of a safe ${formatRate(loan.safeLtv)}`);
  let refused = "";
  await sdk.prepareFixedLoan({ market: USDE, collateral: 10_000n * 10n ** 18n, borrow: loan.safeBorrow + 1n, term: 30, wallet: b }).catch((e: Error) => (refused = e.message));
  check("fixed loan: one unit past the safe LTV is refused before any call is built", /safely borrows at most/.test(refused), refused.slice(0, 90));
  const hard = await sendCalls("bob", loan.calls, USDE);
  check("fixed loan: the lock lands with the SDK's gas limit in its dearest block, where the bare estimate runs out", !!hard && hard.used > hard.estimate && hard.used <= hard.limit, hard ? `estimated ${hard.estimate} in the borrow's own second, used ${hard.used} when mined ${hard.later} s later as the oracle wrote its observation, limit ${hard.limit}` : "");
  const [, bShares, bColl] = await read<readonly [bigint, bigint, bigint]>(MORPHO.blue as `0x${string}`, MorphoAbi, "position", [USDE, b]);
  const after1 = await sdk.readLoanMarket(USDE, b);
  const ltvNow = ltvOf(after1.debt, after1.posted, after1.price) ?? 0n;
  check("fixed loan: Morpho holds the collateral and the debt the SDK said, at the LTV it said", bColl === 10_000n * 10n ** 18n && bShares > 0n && after1.debt >= 5_000_000_000n && after1.debt < 5_000_100_000n && ltvNow >= loan.ltv && ltvNow - loan.ltv < 10n ** 13n && ltvNow < loan.safeLtv, `debt ${formatUsdg(after1.debt, 6)} USDG, LTV ${formatRate(ltvNow, 4)} (quoted ${formatRate(loan.ltv, 4)})`);
  const swapId = (await read<bigint>(c.swaps, ImperionSwapsAbi, "nextId")) - 1n;
  await engine.imperion.step();
  const bobPos = await get(`/api/wallet/${b}/positions`);
  const lockRow = bobPos.positions.find((x: { id: number }) => BigInt(x.id) === swapId);
  check("fixed loan: one lock opened for exactly the borrowed amount, paying fixed, for 30 days", swapId === swapsBefore && bobPos.positions.length === 1 && lockRow && BigInt(lockRow.notional) === 5_000_000_000n && lockRow.pay_fixed === 1 && lockRow.pool.toLowerCase() === borrow30, lockRow ? `swap ${lockRow.id}, notional ${formatUsdg(BigInt(lockRow.notional))} USDG` : JSON.stringify(bobPos).slice(0, 160));
  const bobUsdg = await read<bigint>(USDG, Erc20Abi, "balanceOf", [b]);
  check("fixed loan: the margin and the fee came out of the borrowed USDG, and no more than quoted", bobUsdg <= 5_000_000_000n - loan.lock.margin! - 1n && bobUsdg >= 5_000_000_000n - loan.lock.margin! - (loan.lock.fee! + loan.lock.fee! / 10n + 1n), `${formatUsdg(bobUsdg, 6)} USDG left of 5000 after ${formatUsdg(loan.lock.margin!, 6)} margin and about ${formatUsdg(loan.lock.fee!, 6)} fee`);

  // a market Imperion has no pool for (the stock markets today): no rate is made up and no calls come back, and the
  // borrow-only form still opens the Morpho loan
  const board = await get("/api/board");
  const nvdaRow = board.rows.filter((r: { collateral: { token: string } }) => r.collateral.token.toLowerCase() === nvda).sort((x: { supplied: string; borrowed: string }, y: { supplied: string; borrowed: string }) => Number(BigInt(y.supplied) - BigInt(y.borrowed) - (BigInt(x.supplied) - BigInt(x.borrowed))))[0];
  if (!nvdaRow) check("borrow only: a live NVDA market on the board", false);
  else {
    const m = nvdaRow.id as `0x${string}`;
    const cw = acct.carol!.address;
    const start = await sdk.readLoanMarket(m, cw);
    const room = ((start.price * 5n * 10n ** 18n) / 10n ** 36n) * start.params.lltv / 10n ** 18n;
    const want = room / 4n; // a quarter of what Morpho would allow at most
    const none = await sdk.prepareFixedLoan({ market: m, collateral: 5n * 10n ** 18n, borrow: want, term: 30, wallet: cw });
    check("no rate: the SDK says why, shows no rate and returns no calls", !none.fixed && none.calls.length === 0 && !none.lock.available && none.lock.rate === null && !!none.lock.reason, `reason: ${String(none.lock.reason).replace(/\s+/g, " ").slice(0, 80)}`);
    const only = await sdk.prepareFixedLoan({ market: m, collateral: 5n * 10n ** 18n, borrow: want, term: 30, wallet: cw, borrowOnly: true });
    const swapsThen = await read<bigint>(c.swaps, ImperionSwapsAbi, "nextId");
    await sendCalls("carol", only.calls);
    const got = await sdk.readLoanMarket(m, cw);
    check("borrow only: approve, supplyCollateral, borrow open the Morpho loan, and nothing is locked", only.calls.map((x) => x.step).join(",") === "approve,supplyCollateral,borrow" && got.posted === 5n * 10n ** 18n && got.debt >= want && got.usdgHeld === want && (await read<bigint>(c.swaps, ImperionSwapsAbi, "nextId")) === swapsThen, `${formatUsdg(want)} USDG against 5 NVDA at LTV ${formatRate(only.ltv)} (safe to ${formatRate(only.safeLtv)})`);
  }

  // the order keeper runs the reachable order
  for (const k of engine.keepers.filter((x) => x.name === "orders")) await engine.runKeeper(k);
  await engine.imperion.step();
  const after = await get(`/api/wallet/${a}/positions`);
  check("the order keeper ran the reachable order", after.orders.filter((o: { status: string }) => o.status === "executed").length === 1 && after.positions.length === 7);

  // a month later the keepers settle everything
  await rpc("evm_increaseTime", [`0x${(31 * 86_400).toString(16)}`]);
  await rpc("anvil_mine", ["0x1"]);
  for (const k of engine.keepers.filter((x) => x.name === "settle")) await engine.runKeeper(k);
  await engine.imperion.step();
  const end = await get(`/api/wallet/${a}/positions`);
  const ended = end.positions.filter((p: { status: string }) => p.status === "ended").length;
  const stillOpen = end.positions.filter((p: { status: string }) => p.status === "open").map((p: { pool: string }) => p.pool.toLowerCase());
  check("a month on, the settle keeper settled the 7 and 30 day swaps, the earn position and the cap, and left the 90 and 180 day swaps running", ended === 5 && stillOpen.length === 2 && stillOpen.includes(borrow180) && stillOpen.includes(poolId(USDE, "borrow", 90n * 86_400n)), `${ended} of 7 ended; open: ${end.positions.filter((p: { status: string }) => p.status === "open").map((p: { kind: string; id: number }) => `${p.kind} ${p.id}`).join(", ")}; keeper: ${String((await get("/api/keepers")).keepers.find((k: { name: string }) => k.name === "settle")?.lastDetail).replace(/0x[0-9a-f]{64}/g, "sent").slice(0, 400)}`);
  const owed = await read<bigint>(c.swaps, ImperionSwapsAbi, "owed", [a]);
  check("settlements credited the holder", owed > 0n, `${formatUsdg(owed)} USDG to claim`);
  const earnRow = end.positions.find((p: { earn: number }) => p.earn === 1);
  const fixed = BigInt(earnRow.payout);
  check("the earn position paid at least its fixed amount", fixed >= earnQ.atEnd - 5n, `${formatUsdg(fixed, 6)} vs quoted ${formatUsdg(earnQ.atEnd, 6)} for 30 days (settled a day later, a day more of the same rate)`);
  // the rest of the 180 days: the keepers settle the 90 and 180 day swaps too
  await rpc("evm_increaseTime", [`0x${(150 * 86_400).toString(16)}`]);
  await rpc("anvil_mine", ["0x1"]);
  for (const k of engine.keepers.filter((x) => x.name === "settle")) await engine.runKeeper(k);
  await engine.imperion.step();
  const end180 = await get(`/api/wallet/${a}/positions`);
  const long180 = end180.positions.find((p: { pool: string }) => p.pool.toLowerCase() === borrow180);
  check("180 days on, the settle keeper settled the 90 and 180 day swaps", end180.positions.every((p: { status: string }) => p.status === "ended") && long180?.ended_how === 1, long180 ? `180 day payout ${formatUsdg(BigInt(long180.payout ?? 0))} USDG` : "not found");
  const kr = await get("/api/keepers");
  check("keeper runs recorded", kr.keepers.some((k: { name: string; lastRunAt: number | null }) => k.name === "settle" && k.lastRunAt));
  await engine.stop();
}

main()
  .catch((e) => {
    console.error(e);
    checks.push(["rehearsal", false, String(e).slice(0, 200)]);
  })
  .finally(() => {
    anvil?.kill("SIGTERM");
    const failed = checks.filter((x) => !x[1]);
    console.log(`\n${checks.length - failed.length} of ${checks.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
  });
