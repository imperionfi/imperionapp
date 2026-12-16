"use client";
import { useRef } from "react";
import { scrollLanguage, useMotion } from "@/lib/motion";
import { useLive } from "../Live";
import { ButtonLink } from "../ui/Button";
import { Lines } from "../ui/Lines";

export function FinalCta() {
  const root = useRef<HTMLElement>(null);
  const { deployed } = useLive();
  useMotion(root, scrollLanguage);
  return (
    <section ref={root} className="scene final" data-shot="final" data-side="left">
      <div>
        <Lines className="giant" lines={["Hold", "the", "line"]} />
        <div className="call-do">
          <ButtonLink href="/lock">Launch app</ButtonLink>
          <ButtonLink href="/token" tone="line">$IMPRN token</ButtonLink>
        </div>
        {deployed ? null : <p className="final-more">The rates are live. Locks, deposits and caps open once the contracts are deployed.</p>}
      </div>
    </section>
  );
}
