import type { ReactNode } from "react";

/** The still behind each page's title. */
const ART: Record<string, string> = {
  "Lock your rate": "clasp", "Fixed-rate loan": "gaze", "Limit orders": "hand",
  "Rate caps": "crown", Liquidity: "wing", Token: "stand", Contracts: "wing",
  "Earn a fixed rate": "open", "Practice mode": "gaze", Portfolio: "clasp", "Rate curve": "stand",
};

/** The head of an app page: title, one sentence, and a still of the figure where the page has one. */
export function PageHead({ kicker, side, title, children }: { kicker: string; side: string; title: ReactNode; children?: ReactNode }) {
  const art = ART[kicker];
  return (
    <header className="ph" data-art={art}>
      {art ? <img src={`/figure/${art}.webp`} alt="" aria-hidden /> : null}
      <h1 className="display">{title}</h1>
      {children}
      <p className="ph-side">{side}</p>
    </header>
  );
}

/** A section's title, with a small note on the right. */
export function SecHead({ title, side }: { title: string; side?: string }) {
  return (
    <div className="sec-h">
      <h2 className="display">{title}</h2>
      {side ? <span className="mono mute">{side}</span> : null}
    </div>
  );
}

/** An empty state: one plain sentence that says why it is empty, and what comes next. */
export function Empty({ title, children }: { label: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-t">{title}</p>
      {children}
    </div>
  );
}
