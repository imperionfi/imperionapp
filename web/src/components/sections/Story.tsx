"use client";
import { useRef } from "react";
import { gsap, useMotion } from "@/lib/motion";
import { ButtonLink } from "../ui/Button";
import { Lines } from "../ui/Lines";

/** Five screens of scroll while the figure turns behind them. Each `data-shot` is a framing in three/shots.ts. */
export function Story() {
  const root = useRef<HTMLDivElement>(null);
  useMotion(root, () => {
    gsap.utils.toArray<HTMLElement>("[data-note]").forEach((el) =>
      gsap.fromTo(el, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.8, ease: "power2.out", scrollTrigger: { trigger: el, start: "top 92%", toggleActions: "play none none reverse" } }),
    );
    gsap.from("[data-line]", { yPercent: 112, duration: 1.2, stagger: 0.1, scrollTrigger: { trigger: "[data-call]", start: "top 75%" } });
  });
  return (
    <div ref={root} id="story">
      <section className="scene" data-shot="turn" data-side="left" data-low>
        <div className="note" data-note>
          <h2>The rate never sits still</h2>
          <p>Morpho reprices every USDG loan with every block. What you agreed to on Monday is not what you pay on Friday.</p>
        </div>
      </section>
      <section className="scene" data-shot="crown" data-side="right">
        <div className="note slab" data-note>
          <h2>Imperion fixes it</h2>
          <p>Choose 7, 30, 90 or 180 days. A swap sized to your loan pays the floating rate back to you, so one number is left: the one you saw on the first day.</p>
        </div>
      </section>
      <section className="scene" data-shot="hand" data-side="left">
        <div className="note slab" data-note>
          <h2>Your keys, your loan</h2>
          <p>The loan stays in Morpho and the wallet stays yours. Imperion only ever holds the margin behind the lock.</p>
        </div>
      </section>
      <section className="scene" data-shot="wing" data-side="right" data-low>
        <div className="note slab" data-note>
          <h2>Settled by Morpho’s index</h2>
          <p>At the end of the term the contract reads what Morpho really charged and pays the difference. Nobody reports a price and nobody votes on one.</p>
        </div>
      </section>
      <section className="scene call" data-shot="call" data-side="left">
        <div data-call>
          <Lines className="giant" lines={["Fix", "your", "rate"]} />
          <div className="call-do">
            <ButtonLink href="/lock">Open the lock desk</ButtonLink>
            <ButtonLink href="/practice" tone="line">Practise first</ButtonLink>
          </div>
        </div>
      </section>
    </div>
  );
}
