// The engine's public JSON API and its event stream. Read only, GET only, open to any origin (the SDK and the MCP
// server call it too), with a per-address request budget. Every handler answers from memory or SQLite; nothing here
// waits on the chain.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export type Handler = (req: IncomingMessage, url: URL, m: RegExpMatchArray) => unknown | Promise<unknown>;

export interface ApiOptions {
  routes: [RegExp, Handler][];
  rateLimit?: { perMinute: number };
}

export class Stream {
  private clients = new Set<ServerResponse>();
  private beat: NodeJS.Timeout;
  constructor() {
    this.beat = setInterval(() => {
      for (const c of this.clients) c.write(": beat\n\n");
    }, 25_000);
    this.beat.unref();
  }
  add(res: ServerResponse) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "access-control-allow-origin": "*", "x-accel-buffering": "no" });
    res.write(": open\n\n");
    this.clients.add(res);
    res.on("close", () => this.clients.delete(res));
  }
  send(event: string, data: unknown) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}\n\n`;
    // the default "message" stream too, so a plain EventSource.onmessage sees every update
    const plain = `data: ${JSON.stringify({ event, ...((data as object) ?? {}) }, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}\n\n`;
    for (const c of this.clients) {
      c.write(msg);
      c.write(plain);
    }
  }
  get size() {
    return this.clients.size;
  }
  close() {
    clearInterval(this.beat);
    for (const c of this.clients) c.end();
  }
}

export function startApi(port: number, host: string, opts: ApiOptions, stream: Stream): Promise<Server> {
  const budget = new Map<string, { n: number; at: number }>();
  const per = opts.rateLimit?.perMinute ?? 600;
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" });
      res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET", "access-control-max-age": "86400" });
      return res.end();
    }
    if (req.method !== "GET") return send(405, { error: "GET only" });
    // The engine is reached through the site: the site passes each visitor's address on, so the budget is per
    // visitor. A request with no forwarded address is the site's own server rendering a page, and is not counted.
    const fwd = req.headers["x-forwarded-for"];
    const ip = fwd ? String(fwd).split(",")[0]!.trim() : "";
    const now = Date.now();
    const b = ip ? budget.get(ip) : undefined;
    if (ip && (!b || now - b.at > 60_000)) budget.set(ip, { n: 1, at: now });
    else if (ip && b && ++b.n > per) return send(429, { error: "slow down" });
    if (budget.size > 50_000) budget.clear();

    let url: URL;
    try {
      url = new URL(req.url || "/", "http://engine");
    } catch {
      return send(400, { error: "bad request" });
    }
    if (url.pathname === "/api/stream") return stream.add(res);
    for (const [re, h] of opts.routes) {
      const m = url.pathname.match(re);
      if (!m) continue;
      try {
        const out = await h(req, url, m);
        if (out === undefined) return send(404, { error: "not found" });
        return send(200, out);
      } catch (e) {
        const status = (e as { status?: unknown })?.status;
        if (typeof status === "number" && status >= 400 && status < 500) return send(status, { error: (e as Error).message });
        return send(500, { error: "engine error", detail: String((e as Error).message).slice(0, 200) });
      }
    }
    send(404, { error: "not found" });
  });
  return new Promise((r) => server.listen(port, host, () => r(server)));
}
