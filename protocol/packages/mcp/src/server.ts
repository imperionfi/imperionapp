// The Imperion MCP server: Morpho's real USDG rates, Imperion's curve and quotes, and unsigned transactions to lock a rate,
// take a fixed-rate loan in one step, earn a fixed rate or buy a cap, as tools an AI agent can call. Read-only and keyless by design: it prepares
// transactions, it never signs or sends one. Amounts are taken and given as decimal text (USDG, percent a year) and also
// returned in raw units.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Imperion, formatFixed, formatRate, formatUsdg, parseFixed, parseRate, parseUsdg, type Tx } from "imperion-sdk";

export interface ServerOptions {
  /** the engine's API root; defaults to the public engine at https://imperion.example/api/engine */
  engineUrl?: string;
  imperion?: Imperion;
  rpcUrl?: string;
}

const VERSION = "0.3.0";
const big = (_k: string, x: unknown) => (typeof x === "bigint" ? x.toString() : x);
const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, big, 2) }] });
const fail = (m: string) => ({ content: [{ type: "text" as const, text: m }], isError: true });
const id32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe("a Morpho market id (0x and 64 hex characters)");
const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("a wallet address");
const usdg = (what: string) => z.string().regex(/^\d+(\.\d{1,6})?$/).describe(`${what}, in USDG (for example "250000" or "1000.50")`);
const pct = (what: string) => z.string().regex(/^\d+(\.\d+)?%?$/).describe(`${what}, percent a year (for example "4.5")`);
const term = z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(180)]).optional().describe("term in days: 7, 30, 90 or 180 (30 when absent)");

const txJson = (txs: Tx[]) => txs.map((t) => ({ chainId: t.chainId, to: t.to, data: t.data, value: t.value.toString(), description: t.description }));

/** Adds readable figures next to the raw ones of a quote. */
function readable(q: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...q };
  for (const [k, v] of Object.entries(q)) {
    if (typeof v !== "string" || !/^-?\d+$/.test(v)) continue;
    if (/Apr$|Rate$|^strike$|^forward$|^vol$|^band$/.test(k)) out[`${k}Text`] = formatRate(BigInt(v));
    else if (/^(debt|notional|amount|fee|deposit|atEnd|atTodayRate|costAtToday|lockedCost|saving|initialMargin|premium|cost|maxPayout|floatingCost|saved)$/.test(k)) out[`${k}Text`] = `${formatUsdg(BigInt(v))} USDG`;
  }
  return out;
}

export function createServer(o: ServerOptions = {}): McpServer {
  const imperion = o.imperion ?? new Imperion({ engineUrl: o.engineUrl ?? process.env.IMPERION_ENGINE_URL ?? "https://imperion.example/api/engine", rpcUrl: o.rpcUrl ?? process.env.IMPERION_RPC_URL });
  const server = new McpServer({ name: "imperion", version: VERSION });
  const run = async (f: () => Promise<unknown>) => {
    try {
      return text(await f());
    } catch (e) {
      return fail((e as Error).message);
    }
  };

  server.registerTool("rate_board", { title: "Morpho USDG rates", description: "Every live Morpho market that lends USDG on Robinhood Chain: the borrow and supply rate now, the 6 hour time-averaged rate Imperion prices against, utilization, size, and the rate borrowers really paid over the last day, week and month.", inputSchema: {} }, () =>
    run(async () => {
      const b = await imperion.board();
      return { at: b.at, block: b.block, markets: b.rows.map((r) => ({ id: r.id, collateral: r.collateral.symbol, borrowNow: formatRate(BigInt(r.borrowApr)), borrowAverage: formatRate(BigInt(r.avgBorrowApr)), supplyNow: formatRate(BigInt(r.supplyApr)), utilization: formatRate(BigInt(r.utilization)), supplied: `${formatUsdg(BigInt(r.supplied), 0)} USDG`, borrowed: `${formatUsdg(BigInt(r.borrowed), 0)} USDG`, realized: Object.fromEntries(Object.entries(r.realized).map(([k, v]) => [k, v === null ? null : formatRate(BigInt(v))])) })) };
    }),
  );

  server.registerTool("market_history", { title: "Rate history", description: "A Morpho USDG market's rate history from its first block, one point per day or hour: both share-price indices, the rate charged, and its size.", inputSchema: { market: id32, bucket: z.enum(["day", "hour"]).optional(), days: z.number().int().min(1).max(400).optional().describe("how far back (all of it when absent)") } }, ({ market, bucket, days }) =>
    run(async () => {
      const from = days ? Math.floor(Date.now() / 1000) - days * 86_400 : undefined;
      const h = await imperion.history(market, { bucket: bucket ?? "day", from });
      return { market, points: h.points.map((p) => ({ ts: p.ts, rate: formatRate(BigInt(p.rate) * 31_536_000n), borrowIndex: p.borrowIndex, supplyIndex: p.supplyIndex, borrowed: p.borrowed, supplied: p.supplied })) };
    }),
  );

  server.registerTool("rate_curve", { title: "Rate curve", description: "The expected rate for 7, 30, 90 and 180 days on a market, borrow and supply side, from Imperion's pools (each pool's price is the time-averaged rate moved by what fixed-rate traders are doing).", inputSchema: { market: id32 } }, ({ market }) => run(() => imperion.curve(market)));

  server.registerTool("lookback", { title: "What locking would have saved", description: "What locking a notional on a market N days ago would have saved against paying Morpho's floating rate since, from the real history. When the market's history is shorter than N days, it covers what there is and says so (partial, coveredDays, note).", inputSchema: { market: id32, days: z.number().int().min(1).max(365), notional: usdg("notional").optional() } }, ({ market, days, notional }) =>
    run(async () => readable((await imperion.lookback(market, { days, notional: notional ? parseUsdg(notional) : undefined })) as Record<string, unknown>)),
  );

  server.registerTool("wallet_loans", { title: "A wallet's Morpho loans", description: "Every Morpho USDG loan a wallet has on the markets on the board: debt now (interest accrued to the block), collateral and today's rate.", inputSchema: { wallet: addr } }, ({ wallet }) => run(() => imperion.walletLoans(wallet)));

  server.registerTool("quote_lock", { title: "Quote: lock your rate", description: "What locking costs: today's rate, the time-averaged rate, the fixed rate a lock would pay, the fee, and the term's cost both ways. Give a wallet to size the lock to its loan, or a notional.", inputSchema: { market: id32, term, wallet: addr.optional(), notional: usdg("notional").optional() } }, ({ market, term: t, wallet, notional }) =>
    run(async () => readable(await imperion.quoteLock({ market, term: t, wallet, notional: notional ? parseUsdg(notional) : undefined }))),
  );

  server.registerTool("quote_earn", { title: "Quote: earn a fixed rate", description: "One USDG deposit into Morpho with its rate locked: what goes in, the fixed rate, and the exact amount at the end of the term.", inputSchema: { market: id32, term, amount: usdg("amount") } }, ({ market, term: t, amount }) =>
    run(async () => readable(await imperion.quoteEarn({ market, term: t, amount: parseUsdg(amount) }))),
  );

  server.registerTool("quote_cap", { title: "Quote: rate cap", description: "A cap on Morpho's borrow rate: pay once, and for the term it pays back what Morpho charges above the strike (up to 25 points above it). Premium, fee, most payout, and what it pays at a few average rates.", inputSchema: { market: id32, term, notional: usdg("notional"), strike: pct("strike") } }, ({ market, term: t, notional, strike }) =>
    run(async () => readable(await imperion.quoteCap({ market, term: t, notional: parseUsdg(notional), strike: parseRate(strike) }))),
  );

  const poolOf = (market: string, side: "borrow" | "supply", t?: number) => imperion.poolId(market as `0x${string}`, side, t ?? 30);
  const slip = (r: bigint, up: boolean) => (up ? r + r / 100n + 10n ** 15n : r > r / 100n + 10n ** 15n ? r - r / 100n - 10n ** 15n : 0n);

  server.registerTool("prepare_lock", { title: "Prepare: lock a loan's rate", description: "Unsigned transactions that lock the rate of the wallet's Morpho loan (a swap paying the fixed rate, linked to the loan): a USDG approval if needed, then the swap. Quote first; the wallet signs. Never sends anything.", inputSchema: { market: id32, term, wallet: addr, notional: usdg("notional (the loan's size)"), margin: usdg("margin to post (at least the quote's initial margin)"), maxRate: pct("the most fixed rate to accept").optional(), autoRoll: z.boolean().optional(), rollLimit: pct("renew only at or under this rate").optional() } }, (a) =>
    run(async () => {
      const notional = parseUsdg(a.notional);
      const q = await imperion.quoteLock({ market: a.market, term: a.term, notional });
      const fee = BigInt((q.fee as string | undefined) ?? "0");
      const limit = a.maxRate ? parseRate(a.maxRate) : q.lockedRate ? slip(BigInt(q.lockedRate as string), true) : null;
      if (limit === null) throw new Error(`no locked rate to protect: ${q.reason ?? "quote unavailable"}`);
      const txs = await imperion.prepareLock({ pool: poolOf(a.market, "borrow", a.term), notional, margin: parseUsdg(a.margin), maxFee: fee + fee / 10n + 1n, limitRate: limit, wallet: a.wallet as `0x${string}`, autoRoll: a.autoRoll, rollLimit: a.rollLimit ? parseRate(a.rollLimit) : 0n });
      return { chainId: 4663, quote: readable(q), maxRate: formatRate(limit), transactions: txJson(txs) };
    }),
  );

  server.registerTool("prepare_fixed_loan", { title: "Prepare: a fixed-rate loan in one step", description: "The ordered, unsigned calls for a fixed-rate loan on a Morpho USDG market: approve the collateral for Morpho (if needed), supplyCollateral, borrow, approve USDG for Imperion (if needed), then lock the rate of exactly the borrowed amount for the term. Send them as one EIP-5792 batch (wallet_sendCalls) or one after another, in order. The loan must open at or under the safe LTV, four fifths of the market's liquidation LTV; the answer gives the LTV. When Imperion has no rate for the market yet, `fixed` is false, `lock.reason` says why and `calls` is empty: no rate is ever made up. Pass borrowOnly to get the calls for the Morpho loan alone, at the floating rate. Never sends anything.", inputSchema: { market: id32, term, wallet: addr, collateral: z.string().regex(/^\d+(\.\d{1,18})?$/).describe('collateral to post now, in whole tokens of the market\'s collateral (for example "10" or "0.5"; "0" when enough is already posted)'), borrow: usdg("USDG to borrow; the lock covers exactly this"), borrowOnly: z.boolean().optional().describe("true: leave the lock out and borrow at Morpho's floating rate"), maxRate: pct("the most fixed rate to accept").optional(), autoRoll: z.boolean().optional() } }, (a) =>
    run(async () => {
      const row = (await imperion.board()).rows.find((r) => r.id.toLowerCase() === a.market.toLowerCase());
      if (!row || row.collateral.decimals === null) throw new Error("this market is not a live Morpho USDG market on the rate board");
      const dec = row.collateral.decimals;
      const sym = row.collateral.symbol ?? "collateral";
      const r = await imperion.prepareFixedLoan({ market: a.market as `0x${string}`, collateral: parseFixed(a.collateral, dec), borrow: parseUsdg(a.borrow), term: a.term, wallet: a.wallet as `0x${string}`, borrowOnly: a.borrowOnly, maxRate: a.maxRate ? parseRate(a.maxRate) : undefined, autoRoll: a.autoRoll });
      const u = (v: bigint | null) => (v === null ? null : `${formatUsdg(v)} USDG`);
      const p = (v: bigint | null) => (v === null ? null : formatRate(v));
      return {
        chainId: 4663,
        market: r.market,
        termDays: r.term,
        fixed: r.fixed,
        loan: {
          collateral: sym,
          collateralAdded: `${formatFixed(r.collateral.added, dec)} ${sym}`,
          collateralTotal: `${formatFixed(r.collateral.total, dec)} ${sym}`,
          collateralValue: u(r.collateral.value),
          debtBefore: u(r.debt.before),
          borrow: u(r.debt.borrow),
          debtAfter: u(r.debt.after),
          ltv: p(r.ltv),
          safeLtv: p(r.safeLtv),
          liquidationLtv: p(r.lltv),
          safeBorrow: u(r.safeBorrow),
          raw: { collateralAdded: r.collateral.added, collateralTotal: r.collateral.total, price: r.collateral.price, debtAfter: r.debt.after, ltv: r.ltv, safeLtv: r.safeLtv, lltv: r.lltv },
        },
        floating: { rateNow: p(r.floating.apr), termCostIfItNeverMoved: u(r.floating.cost) },
        lock: { available: r.lock.available, reason: r.lock.reason, pool: r.lock.pool, fixedRate: p(r.lock.rate), maxRate: p(r.lock.maxRate), fee: u(r.lock.fee), margin: u(r.lock.margin), termCost: u(r.lock.cost) },
        note: r.fixed ? "Send the calls in order, as one batch or one by one. One by one, estimate each call's gas only after the call before it has landed, and send it with a quarter more plus 60,000: the same call costs more a block later." : a.borrowOnly ? "Borrow only: this loan floats at Morpho's rate. No lock is in the calls." : "No calls: Imperion has no rate for this loan yet. Wait, or ask again with borrowOnly to borrow at the floating rate.",
        calls: r.calls.map((c) => ({ step: c.step, chainId: c.chainId, to: c.to, data: c.data, value: c.value.toString(), description: c.description })),
      };
    }),
  );

  server.registerTool("prepare_earn", { title: "Prepare: earn a fixed rate", description: "Unsigned transactions that deposit USDG into Morpho with its rate locked for the term: an approval if needed, then the deposit. Never sends anything.", inputSchema: { market: id32, term, wallet: addr, amount: usdg("amount"), minRate: pct("the least fixed rate to accept").optional(), autoRoll: z.boolean().optional() } }, (a) =>
    run(async () => {
      const amount = parseUsdg(a.amount);
      const q = await imperion.quoteEarn({ market: a.market, term: a.term, amount });
      const min = a.minRate ? parseRate(a.minRate) : q.fixedRate ? slip(BigInt(q.fixedRate as string), false) : null;
      if (min === null) throw new Error(`no fixed rate to protect: ${q.reason ?? "quote unavailable"}`);
      const txs = await imperion.prepareEarn({ pool: poolOf(a.market, "supply", a.term), amount, minRate: min, wallet: a.wallet as `0x${string}`, autoRoll: a.autoRoll });
      return { chainId: 4663, quote: readable(q), minRate: formatRate(min), transactions: txJson(txs) };
    }),
  );

  server.registerTool("prepare_cap", { title: "Prepare: buy a rate cap", description: "Unsigned transactions that buy a cap on Morpho's borrow rate: an approval if needed, then the purchase, capped at the quoted cost plus a margin. Never sends anything.", inputSchema: { market: id32, term, wallet: addr, notional: usdg("notional"), strike: pct("strike") } }, (a) =>
    run(async () => {
      const notional = parseUsdg(a.notional);
      const strike = parseRate(a.strike);
      const q = await imperion.quoteCap({ market: a.market, term: a.term, notional, strike });
      if (!q.available) throw new Error(`no cap price: ${q.reason}`);
      const cost = BigInt(q.cost as string);
      const txs = await imperion.prepareCap({ pool: poolOf(a.market, "borrow", a.term), notional, strike, maxCost: cost + cost / 50n + 1n, wallet: a.wallet as `0x${string}` });
      return { chainId: 4663, quote: readable(q), transactions: txJson(txs) };
    }),
  );

  server.registerTool("positions", { title: "A wallet's positions", description: "Every lock, swap, earn position and cap a wallet holds or held, and its limit orders.", inputSchema: { wallet: addr } }, ({ wallet }) => run(() => imperion.walletPositions(wallet)));

  server.registerTool("position", { title: "One position", description: "One swap with its live figures: equity at the market, maintenance margin, what closing now would pay, and the loan it covers for a lock.", inputSchema: { id: z.number().int().min(1) } }, ({ id }) => run(() => imperion.position(id)));

  server.registerTool("prepare_close", { title: "Prepare: close a position", description: "An unsigned transaction that closes a swap or earn position at the market (an early exit), accepting an unwind rate no worse than given.", inputSchema: { id: z.number().int().min(1), to: addr, worstRate: pct("the worst unwind rate to accept").optional() } }, ({ id, to, worstRate }) =>
    run(async () => {
      const p = (await imperion.position(id)) as { pay_fixed: number; live: { close: { unwindRate: string } | null } | null };
      const ur = p.live?.close ? BigInt(p.live.close.unwindRate) : null;
      const payer = p.pay_fixed === 1;
      const limit = worstRate ? parseRate(worstRate) : ur === null ? (payer ? 0n : 2n ** 255n) : slip(ur, !payer);
      return { chainId: 4663, transactions: txJson(await imperion.prepareClose(BigInt(id), limit, to as `0x${string}`)) };
    }),
  );

  server.registerTool("prepare_settings", { title: "Prepare: renewal and loss limit", description: "An unsigned transaction that turns auto-renewal on or off, sets the worst renewal rate and the loss limit of a swap.", inputSchema: { id: z.number().int().min(1), autoRoll: z.boolean(), rollLimit: pct("renew only at or better than this rate (empty: any rate)").optional(), lossLimit: usdg("close at the market once the loss reaches this") } }, (a) =>
    run(async () => ({ chainId: 4663, transactions: txJson(await imperion.prepareSettings(BigInt(a.id), a.autoRoll, a.rollLimit ? parseRate(a.rollLimit) : 0n, parseUsdg(a.lossLimit))) })),
  );

  server.registerTool("vaults", { title: "Liquidity vaults", description: "Each liquidity vault: what it holds and where, fees earned, how its share price moved, what could be withdrawn now, and the loss its pools are sized to absorb.", inputSchema: {} }, () => run(() => imperion.vaults()));

  server.registerTool("burns", { title: "Burn log", description: "Every buy-and-burn of the token: ETH spent, tokens burned, total supply, and when the next burn is due.", inputSchema: {} }, () => run(() => imperion.burns()));

  server.registerTool("engine_status", { title: "Engine status", description: "Whether the Imperion engine is current: the rate board, the history, Imperion's contracts, and each keeper's last run.", inputSchema: {} }, () => run(() => imperion.health()));

  return server;
}
