"use client";
import { useRef } from "react";
import { scrollLanguage, useMotion } from "@/lib/motion";
import { CapLedger } from "../features/CapLedger";
import { ChainLens } from "../features/ChainLens";
import { EarnPath } from "../features/EarnPath";
import { LockSwitch } from "../features/LockSwitch";
import { Lines } from "../ui/Lines";

export function Features() {
  const root = useRef<HTMLElement>(null);
  useMotion(root, scrollLanguage);
  return (
    <section ref={root} id="features" className="sheet features">
      <Lines className="large" lines={["Lock it, cap it", "or earn it"]} />
      <div className="feature-grid" data-rise-group>
        <div data-rise className="cell-kill"><LockSwitch /></div>
        <div data-rise className="cell-logs"><CapLedger /></div>
      </div>
      <div className="feature-grid" data-rise-group>
        <div data-rise className="cell-cipher"><ChainLens /></div>
        <div data-rise className="cell-route"><EarnPath /></div>
      </div>
    </section>
  );
}
