"use client";
// The next burn, counted down to the second: the burn pot's own schedule as the engine reads it from the chain, read
// again every 30 seconds and right after the count reaches zero.
import { useEffect, useState } from "react";
import { fixed } from "@/lib/format";

type Next = { ethToSpend: string; at: string; ready: boolean; tokensHeld: string } | undefined;

function clock(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

export function BurnClock({ initial, live, launched }: { initial: Next; live: boolean; launched: boolean }) {
  const [next, setNext] = useState<Next>(initial);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    const r = setInterval(() => setTick((x) => x + 1), 30_000);
    return () => (clearInterval(t), clearInterval(r));
  }, []);

  const at = next ? Number(next.at) : 0;
  const left = at - now;
  const due = left <= 0;

  useEffect(() => {
    if (!live) return;
    let alive = true;
    fetch("/api/engine/burns", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => alive && b?.next && setNext(b.next))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [live, tick, due]);

  const pot = next ? BigInt(next.ethToSpend || "0") : 0n;
  const value = !live || !next ? (launched ? "Not started" : "After launch") : !due ? clock(left) : pot > 0n ? "Due now" : "Waiting";
  const note = !live || !next
    ? (launched ? "The clock starts when the burn contract is running." : "The clock starts when $IMPRN is live.")
    : !due
      ? "Until the next burn. At most one every 30 minutes."
      : pot > 0n
        ? "The next burn goes out with the next keeper round."
        : "Burns resume as soon as trading fills the pot.";

  return (
    <div className="ans two">
      <div>
        <span className="mono">Next burn</span>
        <div className="v" aria-live="off">{value}</div>
        <p className="s">{note}</p>
      </div>
      <div>
        <span className="mono">In the pot</span>
        <div className="v">{live && next ? fixed(next.ethToSpend, 18, 4) : "0"}<small>ETH</small></div>
        <p className="s">Spent on the next burn, buying $IMPRN back to burn it.</p>
      </div>
    </div>
  );
}
