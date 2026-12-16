// Status history. Once a minute the engine writes down what its own status said: whether it was running, whether each
// of its data sources was current (the live rate board, the Morpho history, Imperion's own contracts once deployed) and
// whether each keeper that is on had its last run end without an error. /api/uptime turns the last 24 hours of those
// checks into an uptime figure, a timeline and a list of problems for every one of them. Rows older than 7 days are
// removed.
import type { DB } from "./db.js";

export type CheckKind = "engine" | "keeper" | "source";

export interface CheckInput {
  ok: boolean;
  keepers: { name: string; on: boolean; lastError: string | null }[];
  sources: { name: string; ok: boolean }[];
}

export const CHECK_EVERY_S = 60;
const KEEP_S = 7 * 86400;

/** Write one check for the engine, every source and every keeper that is on, all at the same second. */
export function recordChecks(db: DB, h: CheckInput, at: number): void {
  const ins = db.prepare("INSERT OR REPLACE INTO checks (at, kind, name, ok) VALUES (?, ?, ?, ?)");
  db.transaction(() => {
    ins.run(at, "engine", "engine", h.ok ? 1 : 0);
    for (const k of h.keepers) if (k.on) ins.run(at, "keeper", k.name, k.lastError ? 0 : 1);
    for (const f of h.sources) ins.run(at, "source", f.name, f.ok ? 1 : 0);
    db.prepare("DELETE FROM checks WHERE at < ?").run(at - KEEP_S);
  })();
}

export interface UptimeRow {
  kind: CheckKind;
  name: string;
  /** share of checks that passed over the window, 0..1, or null when nothing was recorded */
  uptime: number | null;
  checks: number;
  /** one value per slot, oldest first: share of the slot's checks that passed, or null when the slot has none */
  slots: (number | null)[];
  /** runs of failed checks in the window, newest first */
  incidents: { from: number; to: number; checks: number }[];
}

export interface Uptime {
  at: number;
  hours: number;
  slotSeconds: number;
  /** the first check ever written: the history starts here */
  since: number | null;
  everySeconds: number;
  rows: UptimeRow[];
}

/**
 * The last `hours` hours of checks, cut into `slots` equal slots ending at `now`. Minutes in which the engine wrote
 * no check at all count against the engine (it was down or restarting); they say nothing about keepers or sources,
 * which can only be checked while the engine runs.
 */
export function uptime(db: DB, now: number, hours = 24, slots = 96): Uptime {
  const span = hours * 3600;
  const slotS = Math.floor(span / slots);
  const start = now - slotS * slots;
  const first = db.prepare("SELECT MIN(at) AS at FROM checks").get() as { at: number | null };
  const since = first.at ?? null;
  const rows = db.prepare("SELECT at, kind, name, ok FROM checks WHERE at > ? AND at <= ? ORDER BY at").all(start, now) as { at: number; kind: CheckKind; name: string; ok: number }[];

  const by = new Map<string, { kind: CheckKind; name: string; list: { at: number; ok: number }[] }>();
  for (const r of rows) {
    const key = `${r.kind}:${r.name}`;
    let e = by.get(key);
    if (!e) by.set(key, (e = { kind: r.kind, name: r.name, list: [] }));
    e.list.push({ at: r.at, ok: r.ok });
  }
  if (!by.has("engine:engine") && since !== null) by.set("engine:engine", { kind: "engine", name: "engine", list: [] });

  const order: Record<CheckKind, number> = { engine: 0, source: 1, keeper: 2 };
  const out: UptimeRow[] = [];
  for (const e of by.values()) {
    const pass = new Array<number>(slots).fill(0);
    const seen = new Array<number>(slots).fill(0);
    for (const c of e.list) {
      const i = Math.min(slots - 1, Math.floor((c.at - start - 1) / slotS));
      seen[i]!++;
      pass[i]! += c.ok;
    }
    let okAll = 0;
    let all = 0;
    const s: (number | null)[] = [];
    for (let i = 0; i < slots; i++) {
      let expect = seen[i]!;
      if (e.kind === "engine" && since !== null) {
        // the minutes of this slot since the history began: each one should have a check
        const from = Math.max(start + i * slotS, since - 1);
        const to = Math.min(start + (i + 1) * slotS, now);
        const due = to > from ? Math.floor((to - from) / CHECK_EVERY_S) : 0;
        expect = Math.max(expect, due);
      }
      s.push(expect ? Math.min(1, pass[i]! / expect) : null);
      okAll += pass[i]!;
      all += expect;
    }
    out.push({ kind: e.kind, name: e.name, uptime: all ? Math.min(1, okAll / all) : null, checks: e.list.length, slots: s, incidents: incidents(e.list) });
  }
  out.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
  return { at: now, hours, slotSeconds: slotS, since, everySeconds: CHECK_EVERY_S, rows: out };
}

/** Runs of failed checks, newest first, at most 20. A gap of more than 3 minutes between checks ends a run. */
function incidents(list: { at: number; ok: number }[]) {
  const runs: { from: number; to: number; checks: number }[] = [];
  let cur: { from: number; to: number; checks: number } | null = null;
  for (const c of list) {
    if (c.ok) {
      cur = null;
      continue;
    }
    if (cur && c.at - cur.to <= 3 * CHECK_EVERY_S) {
      cur.to = c.at;
      cur.checks++;
    } else {
      cur = { from: c.at, to: c.at, checks: 1 };
      runs.push(cur);
    }
  }
  return runs.reverse().slice(0, 20);
}
