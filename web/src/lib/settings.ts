// What the owner can change from /admin without a rebuild: the token's contract address and the two public links.
// Kept in one JSON file on the server. Server only.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cache } from "react";
import { connection } from "next/server";
import { SITE } from "./routes";

export type Settings = { ca: string; x: string; github: string };
export type Field = keyof Settings;

const FILE = process.env.SETTINGS_FILE || join(/* turbopackIgnore: true */ process.cwd(), "data", "settings.json");

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const X_NAME = /^[A-Za-z0-9_]{1,15}$/;
const GH_PATH = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9._-]{1,100})?$/;

/** "@name", "name", "x.com/name" or a full link, down to the part after the host. Null when it is another site. */
function pathOn(hosts: string[], raw: string): string | null {
  if (!/[/:]/.test(raw)) return raw.replace(/^@/, "");
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.username || u.password || u.port) return null;
    return hosts.includes(u.hostname.toLowerCase().replace(/^www\./, "")) ? u.pathname.replace(/^\/+|\/+$/g, "") : null;
  } catch {
    return null;
  }
}

/** Checks and tidies what was typed. An empty field is allowed and hides that item on the site. */
export function parseSettings(raw: Record<Field, string>): { value: Settings; errors: Partial<Record<Field, string>> } {
  const errors: Partial<Record<Field, string>> = {};
  const value: Settings = { ca: "", x: "", github: "" };
  const ca = raw.ca.trim();
  if (ca && (!ADDRESS.test(ca) || /^0x0{40}$/.test(ca))) errors.ca = "A contract address is 0x followed by 40 characters (0-9, a-f).";
  else value.ca = ca;
  const x = raw.x.trim();
  if (x) {
    const name = pathOn(["x.com", "twitter.com"], x);
    if (name && X_NAME.test(name)) value.x = `https://x.com/${name}`;
    else errors.x = "Use a profile such as https://x.com/name or @name.";
  }
  const gh = raw.github.trim();
  if (gh) {
    const path = /^[\w-]+\/[\w.-]+$/.test(gh) && !/^github\.com\//i.test(gh) ? gh : pathOn(["github.com"], gh);
    if (path && GH_PATH.test(path)) value.github = `https://github.com/${path}`;
    else errors.github = "Use a profile or repository such as https://github.com/name/repo.";
  }
  return { value, errors };
}

/** The saved values. Before the first save, the links come from the environment. */
export const getSettings = cache(async (): Promise<Settings> => {
  await connection();
  const fallback: Settings = { ca: "", x: SITE.x, github: SITE.github };
  try {
    const j = JSON.parse(await readFile(FILE, "utf8")) as Partial<Settings>;
    const s = (v: unknown) => (typeof v === "string" ? v : "");
    // checked again on the way out, so a hand-edited file cannot put an unsafe link on the site
    return parseSettings({ ca: s(j.ca), x: s(j.x), github: s(j.github) }).value;
  } catch {
    return fallback;
  }
});

export async function saveSettings(next: Settings): Promise<void> {
  await mkdir(dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify({ ...next, savedAt: new Date().toISOString() }, null, 2) + "\n", "utf8");
  await rename(tmp, FILE);
}
