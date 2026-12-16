"use client";
import { useEffect, useState } from "react";

/** The token's contract address with a copy button. `short` shows its two ends but always copies all of it. */
export function CopyCa({ ca, short = false }: { ca: string; short?: boolean }) {
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(""), 2000);
    return () => clearTimeout(t);
  }, [said]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ca);
      setSaid("Copied");
    } catch {
      // no clipboard access (plain http, or an in-app browser): the older way
      const t = document.createElement("textarea");
      t.value = ca;
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.append(t);
      t.select();
      setSaid(document.execCommand("copy") ? "Copied" : "Copy failed");
      t.remove();
    }
  };
  return (
    <span className="ca">
      <span className="ca-k">CA</span>
      <code title={ca}>{short ? `${ca.slice(0, 8)}...${ca.slice(-6)}` : ca}</code>
      <button type="button" onClick={copy} aria-label="Copy the contract address"><span aria-live="polite">{said || "Copy"}</span></button>
    </span>
  );
}
