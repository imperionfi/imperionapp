"use client";
import { useRef } from "react";
import { scrollLanguage, useMotion } from "@/lib/motion";
import { ButtonLink } from "../ui/Button";
import { Lines } from "../ui/Lines";
import { MarketPicker } from "./MarketPicker";

const DESKS = [
  { name: "Orders", line: "Name the rate you want.", more: "Leave an order and it fills only when the pool reaches your number. Cancel any time.", href: "/orders", cta: "Place an order" },
  { name: "Liquidity", line: "Take the other side.", more: "Vaults back every lock and cap for fees and premiums. They can also lose.", href: "/liquidity", cta: "See the vaults" },
  { name: "Practice", line: "Try it with nothing at stake.", more: "25,000 practice USDG, measured against Morpho’s real rate. No wallet.", href: "/practice", cta: "Start practising" },
];

export function Product() {
  const root = useRef<HTMLElement>(null);
  useMotion(root, scrollLanguage);
  return (
    <section ref={root} className="sheet dark">
      <div id="markets" className="product">
        <Lines className="large" lines={["Pick the market", "you stand in"]} />
        <p className="product-lead">Borrow rates on Morpho’s largest USDG markets, read from Robinhood Chain every 15 seconds.</p>
        <MarketPicker />
      </div>
      <div id="desks" className="pricing">
        <Lines className="large" lines={["Three more", "places to stand"]} />
        <div className="plans" data-rise-group>
          {DESKS.map((d) => (
            <article key={d.name} className="plan" data-rise>
              <h3 className="display">{d.name}</h3>
              <div className="plan-what"><p>{d.line}</p><p>{d.more}</p></div>
              <ButtonLink href={d.href} tone="light">{d.cta}</ButtonLink>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
