"use client";
import Link from "next/link";
import { useState } from "react";
import { Tilt } from "../ui/Tilt";

const FLOAT = "M0 60 C 60 10 110 96 170 56 S 280 8 340 62 S 450 104 520 46 S 640 20 700 66 S 820 96 880 40 S 960 44 1000 58";
const FIXED = "M0 56 C 60 56 110 56 170 56 S 280 56 340 56 S 450 56 520 56 S 640 56 700 56 S 820 56 880 56 S 960 56 1000 56";

/** The visitor fixes a wandering rate and watches the line go flat. */
export function LockSwitch() {
  const [locked, setLocked] = useState(false);
  const d = locked ? FIXED : FLOAT;
  return (
    <Tilt max={2.4} className="feature f-kill">
      <div data-locked={locked || undefined}>
        <img src="/figure/crown.webp" alt="The gold crown, its spikes rising over pale hair" width={1200} height={1200} loading="lazy" />
        <div className="f-kill-copy">
          <h3 className="display">Lock a loan</h3>
          <p>Your loan stays in Morpho. A swap sized to it pays the floating rate back to you, so one fixed rate is all that is left.</p>
          <div className="f-kill-do">
            <button type="button" className="btn" data-tone="line" aria-pressed={locked} onClick={() => setLocked(!locked)}>
              <span>{locked ? "Let it float" : "Lock the rate"}</span>
            </button>
            <Link className="text-link" href="/lock">Open the lock desk</Link>
          </div>
        </div>
        <div className="f-kill-line" role="status">
          <svg viewBox="0 0 1000 112" preserveAspectRatio="none" aria-hidden><path d={d} style={{ d: `path("${d}")` } as React.CSSProperties} /></svg>
          <span>{locked ? "Locked. One rate to the last day." : "Floating. Repriced with every block."}</span>
        </div>
      </div>
    </Tilt>
  );
}
