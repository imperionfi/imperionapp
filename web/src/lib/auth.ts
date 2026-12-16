// One owner, one password. The password is never stored: ADMIN_PASSWORD_HASH holds "salt:scrypt" in hex.
// Set it with `npm run admin:password`. Without it the panel stays closed. Server only.
import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";

const COOKIE = "imperion_admin";
const HOURS = 8;
const WINDOW_MS = 15 * 60_000;
const PER_VISITOR = 5;
const OVERALL = 40;

const stored = () => process.env.ADMIN_PASSWORD_HASH || "";
export const adminReady = (): boolean => /^[0-9a-f]{32}:[0-9a-f]{128}$/.test(stored());

// Signed with the stored hash, so changing the password signs everyone out.
const sign = (body: string) => createHmac("sha256", `imperion-admin:${stored()}`).update(body).digest();

let tries: { who: string; at: number }[] = [];

/** Counts the attempt before checking it, so parallel guesses cannot slip past the limit. */
function allowed(who: string): boolean {
  const now = Date.now();
  tries = tries.filter((t) => now - t.at < WINDOW_MS);
  if (tries.length >= OVERALL || tries.filter((t) => t.who === who).length >= PER_VISITOR) return false;
  tries.push({ who, at: now });
  return true;
}

export async function signIn(password: string): Promise<"ok" | "wrong" | "wait" | "closed"> {
  if (!adminReady()) return "closed";
  const h = await headers();
  const who = (h.get("x-forwarded-for") || "").split(",")[0]!.trim() || "unknown";
  if (!allowed(who)) return "wait";
  const [salt, hash] = stored().split(":") as [string, string];
  const got = await new Promise<Buffer>((ok, no) => scrypt(password.slice(0, 200), Buffer.from(salt, "hex"), 64, (e, k) => (e ? no(e) : ok(k))));
  if (!timingSafeEqual(got, Buffer.from(hash, "hex"))) return "wrong";
  tries = tries.filter((t) => t.who !== who);
  const body = `${Date.now() + HOURS * 3_600_000}.${randomBytes(12).toString("hex")}`;
  (await cookies()).set(COOKIE, `${body}.${sign(body).toString("hex")}`, {
    httpOnly: true,
    sameSite: "strict",
    secure: h.get("x-forwarded-proto") === "https" || !/^(localhost|127\.0\.0\.1)(:|$)/.test(h.get("host") || ""),
    path: "/admin",
    maxAge: HOURS * 3600,
  });
  return "ok";
}

export async function signedIn(): Promise<boolean> {
  if (!adminReady()) return false;
  const m = /^((\d{13})\.[0-9a-f]{24})\.([0-9a-f]{64})$/.exec((await cookies()).get(COOKIE)?.value || "");
  return !!m && timingSafeEqual(sign(m[1]!), Buffer.from(m[3]!, "hex")) && Number(m[2]) > Date.now();
}

export async function signOut(): Promise<void> {
  (await cookies()).delete({ name: COOKIE, path: "/admin" });
}
