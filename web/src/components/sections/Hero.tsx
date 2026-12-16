"use client";
import Link from "next/link";
import { useRef } from "react";
import { rate } from "@/lib/format";
import { gsap, useMotion } from "@/lib/motion";
import { CopyCa } from "../CopyCa";
import { useTop } from "../Live";

const WORD = "IMPERION";

/** The name fills the width and stands behind the crown; everything else keeps to the edges. */
export function Hero({ ca }: { ca: string }) {
  const root = useRef<HTMLElement>(null);
  const top = useTop();
  useMotion(root, () => {
    gsap.from("[data-letter]", { yPercent: 106, duration: 1.5, stagger: 0.045, delay: 0.1 });
    gsap.from("[data-hero-foot] > *", { autoAlpha: 0, y: 20, duration: 1.2, stagger: 0.12, delay: 0.9 });
    gsap.from("[data-hero-ca]", { autoAlpha: 0, duration: 1.2, delay: 1.1 });
    gsap.to("[data-word]", { opacity: 0.35, yPercent: 14, ease: "none", scrollTrigger: { trigger: root.current, start: "top top", end: "70% top", scrub: true } });
  });
  return (
    <section ref={root} id="top" className="hero" data-shot="hero">
      <h1 className="word" data-word aria-label="Imperion. Fixed rates on Robinhood Chain">
        {[...WORD].map((l, i) => <span key={i} aria-hidden><span data-letter>{l}</span></span>)}
      </h1>
      <div className="hero-foot" data-hero-foot>
        <p className="caps">Fixed rates on<br />Robinhood Chain<br />7, 30, 90 or 180 days</p>
        <div className="hero-do">
          {top ? <p className="caps hero-rate">{top.collateral.symbol} on Morpho now<br /><Link href="/markets">{rate(top.borrowApr)}% and floating</Link></p> : null}
        </div>
      </div>
      <div className="hero-ca" data-hero-ca>
        <Link href="/token">$IMPRN</Link>
        {ca ? <CopyCa ca={ca} short /> : <span className="ca"><span className="ca-k">CA</span> Shown here at launch</span>}
      </div>
    </section>
  );
}
