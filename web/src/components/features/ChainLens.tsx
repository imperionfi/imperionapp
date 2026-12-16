"use client";
import { useRef, type PointerEvent } from "react";

const PLAIN =
  "Morpho, the lending market. The borrow index now, the borrow index then. The change between them is the interest every borrower was charged. A lock settles on that change, read from Morpho in the same transaction. No price feed of ours, no committee, no keeper whose word you take. ";
const TEXT = PLAIN.repeat(3);
/** Deterministic, so server and client render the same characters. */
const HEX = (() => {
  let s = 7;
  return [...TEXT].map((c) => (c === " " ? " " : "0123456789abcdef"[(s = (s * 1103515245 + c.charCodeAt(0) + 12345) % 2147483647) % 16])).join("");
})();

/** Two aligned layers of text; a lens that follows the pointer or finger shows the readable one. */
export function ChainLens() {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: PointerEvent) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--lx", `${e.clientX - r.left}px`);
    el.style.setProperty("--ly", `${e.clientY - r.top}px`);
  };
  return (
    <div ref={ref} className="feature f-cipher" onPointerMove={move} onPointerDown={move}>
      <div className="f-cipher-field" aria-hidden><p>{HEX}</p><p>{TEXT}</p></div>
      <div className="f-cipher-copy">
        <h3 className="display">Settled by Morpho’s own index</h3>
        <p>Nobody reports the rate to Imperion. It is read from Morpho’s contract. Move across the bytes to read it.</p>
      </div>
    </div>
  );
}
