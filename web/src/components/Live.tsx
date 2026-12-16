"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { EMPTY_BOARD, type Board, type BoardRow } from "@/lib/types";

interface LiveValue {
  board: Board;
  /** Imperion's contracts are deployed (the engine says so) */
  deployed: boolean;
  /** ms when the last good answer arrived (0: never) */
  freshAt: number;
  misses: number;
}

const Ctx = createContext<LiveValue>({ board: EMPTY_BOARD, deployed: false, freshAt: 0, misses: 0 });
export const useLive = () => useContext(Ctx);

/** The largest market on the board: the one the homepage figures are read from. */
export const useTop = (): BoardRow | null => useLive().board.rows[0] ?? null;

/** Holds the rate board on the client: the server's first read, then a 30 s poll, and a fresh read on every board
 *  event from the engine's stream (every 15 seconds while the engine is up). */
export function Live({ initial, deployed, children }: { initial: Board; deployed: boolean; children: ReactNode }) {
  const [v, setV] = useState<LiveValue>({ board: initial, deployed, freshAt: (initial.at ?? 0) * 1000, misses: 0 });
  const busy = useRef(false);

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const r = await fetch("/api/engine/board", { cache: "no-store", signal: AbortSignal.timeout(12_000) });
        if (!r.ok) throw new Error(String(r.status));
        const b = (await r.json()) as Board;
        if (alive && b && b.at && Array.isArray(b.rows)) setV((o) => ({ ...o, board: b, freshAt: Date.now(), misses: 0 }));
        else if (alive) setV((o) => ({ ...o, misses: o.misses + 1 }));
      } catch {
        if (alive) setV((o) => ({ ...o, misses: o.misses + 1 }));
      } finally {
        busy.current = false;
      }
    };
    const t = setInterval(pull, 30_000);
    let es: EventSource | null = null;
    try {
      es = new EventSource("/api/engine/stream");
      // every board refresh on the engine's stream: read the whole board again, so rates, sizes and indices
      // always come from one block
      es.addEventListener("board", () => void pull());
    } catch {}
    return () => {
      alive = false;
      clearInterval(t);
      es?.close();
    };
  }, []);

  return <Ctx.Provider value={v}>{children}</Ctx.Provider>;
}
