"use client";
import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "@/lib/motion";

/** The studio ground and the winged figure, fixed behind the landing page. Falls back to the plain still. */
export function Figure() {
  const ground = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "live" | "failed">("loading");
  useEffect(() => {
    let off = () => {};
    let gone = false;
    import("@/three/figure")
      .then(({ createFigure }) => {
        if (gone) return;
        off = createFigure({ canvas: canvas.current!, ground: ground.current!, still: prefersReducedMotion(), onReady: () => setState("live"), onFail: () => setState("failed") });
      })
      .catch(() => setState("failed"));
    return () => {
      gone = true;
      off();
    };
  }, []);
  return (
    <>
      <div ref={ground} className="ground" aria-hidden />
      <div className="figure" aria-hidden data-state={state}>
        <canvas ref={canvas} />
        {state === "failed" ? <img src="/figure/still.webp" alt="" /> : null}
        <noscript><img src="/figure/still.webp" alt="" /></noscript>
      </div>
    </>
  );
}
