import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useEffect, useLayoutEffect, type RefObject } from "react";

gsap.registerPlugin(ScrollTrigger);
gsap.defaults({ ease: "imperion", duration: 1.1 });
gsap.registerEase("imperion", (t) => 1 - Math.pow(1 - t, 4));

export { gsap, ScrollTrigger };

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
export const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Runs GSAP code scoped to a ref, skipped under reduced motion and reverted on unmount. */
export function useMotion(ref: RefObject<HTMLElement | null>, setup: (root: HTMLElement) => void | (() => void)) {
  useIsoLayoutEffect(() => {
    if (!ref.current || prefersReducedMotion()) return;
    const ctx = gsap.context(() => setup(ref.current!), ref);
    return () => ctx.revert();
    // setup is read once on purpose: timelines are built per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/**
 * The site's shared scroll language, opted into with data attributes:
 *   data-line      headline line rising out of its mask
 *   data-rise      supporting block, staggered inside a [data-rise-group]
 *   data-unveil    picture opening from one edge while it settles
 *   data-drift="n" layer moving n% of its height against the scroll
 */
export function scrollLanguage(root: HTMLElement) {
  const all = (s: string, r: Element = root) => gsap.utils.toArray<HTMLElement>(s, r);

  all("[data-lines]").forEach((block) =>
    gsap.from(all("[data-line]", block), {
      yPercent: 112,
      duration: 1.25,
      stagger: 0.09,
      scrollTrigger: { trigger: block, start: "top 82%", once: true },
    }),
  );
  all("[data-rise-group]").forEach((group) =>
    gsap.from(all("[data-rise]", group), {
      y: 44,
      autoAlpha: 0,
      stagger: 0.1,
      clearProps: "transform,opacity,visibility",
      scrollTrigger: { trigger: group, start: "top 80%", once: true },
    }),
  );
  all("[data-unveil]").forEach((frame) => {
    const tl = gsap.timeline({ defaults: { duration: 1.5 }, scrollTrigger: { trigger: frame, start: "top 80%", once: true } });
    tl.from(frame, { clipPath: "inset(100% 0% 0% 0%)" });
    const img = frame.querySelector("img");
    if (img) tl.from(img, { scale: 1.22 }, 0);
  });
  all("[data-drift]").forEach((el) => {
    const n = Number(el.dataset.drift);
    gsap.fromTo(
      el,
      { yPercent: n },
      { yPercent: -n, ease: "none", scrollTrigger: { trigger: el.parentElement, start: "top bottom", end: "bottom top", scrub: 0.6 } },
    );
  });
}
