"use client";
import { useEffect, useRef, type ComponentProps } from "react";
import { gsap, prefersReducedMotion } from "@/lib/motion";

/** Pulls an element toward the pointer while it is close, then lets it settle back. */
export function useMagnetic<T extends HTMLElement>(strength = 0.28) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion() || !matchMedia("(pointer: fine)").matches) return;
    const x = gsap.quickTo(el, "x", { duration: 0.7, ease: "power3.out" });
    const y = gsap.quickTo(el, "y", { duration: 0.7, ease: "power3.out" });
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2 - Number(gsap.getProperty(el, "x")));
      const dy = e.clientY - (r.top + r.height / 2 - Number(gsap.getProperty(el, "y")));
      x(gsap.utils.clamp(-14, 14, dx * strength));
      y(gsap.utils.clamp(-10, 10, dy * strength));
    };
    const leave = () => (x(0), y(0));
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      gsap.killTweensOf(el);
    };
  }, [strength]);
  return ref;
}

export function Arrow({ down = false }: { down?: boolean }) {
  const d = down ? "M8 2.500v10M3.800 8.500 8 12.700l4.200-4.200" : "M4 12 12 4M5.500 4H12v6.500";
  return (
    <span className="arrow" data-down={down || undefined} aria-hidden>
      {[0, 1].map((i) => (
        <svg key={i} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.600">
          <path d={d} />
        </svg>
      ))}
    </span>
  );
}

type Props = ComponentProps<"a"> & { tone?: "solid" | "line" | "light"; icon?: "out" | "down" | "none" };

export function ButtonLink({ tone = "solid", icon = "out", className = "", children, ...rest }: Props) {
  const ref = useMagnetic<HTMLAnchorElement>();
  return (
    <a ref={ref} className={`btn ${className}`} data-tone={tone} {...rest}>
      <span>{children}</span>
      {icon !== "none" && <Arrow down={icon === "down"} />}
    </a>
  );
}
