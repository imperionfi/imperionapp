// The browser's way to the engine. Only these read-only paths pass; everything else is a 404.
import { ENGINE_URL } from "@/lib/data";

const ID = "0x[0-9a-fA-F]{64}";
const ADDR = "0x[0-9a-fA-F]{40}";
const ALLOWED = new RegExp(
  `^(board|markets|markets/${ID}|markets/${ID}/history|curve|curve/history|pools|lookback|quote/(lock|earn|cap)|wallet/${ADDR}/(loans|positions)|positions/\\d{1,12}|caps/\\d{1,12}|vaults|vaults/${ADDR}|vaults/${ADDR}/history|burns|contracts|health|uptime|keepers|stream)$`,
);

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const p = path.join("/");
  if (!ALLOWED.test(p)) return Response.json({ error: "not found" }, { status: 404 });
  const search = new URL(req.url).search;
  try {
    const upstream = await fetch(`${ENGINE_URL}/api/${p}${search}`, {
      cache: "no-store",
      signal: p === "stream" ? req.signal : AbortSignal.timeout(12_000),
      headers: {
        accept: p === "stream" ? "text/event-stream" : "application/json",
        // the visitor's own address, so the engine's per-visitor budget is not shared by everyone
        "x-forwarded-for": (req.headers.get("x-forwarded-for") || "").split(",")[0]!.trim() || "unknown",
      },
    });
    const headers = new Headers({ "content-type": upstream.headers.get("content-type") || "application/json", "cache-control": "no-store" });
    if (p === "stream") headers.set("x-accel-buffering", "no");
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return Response.json({ error: "engine unavailable" }, { status: 503 });
  }
}
