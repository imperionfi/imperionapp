"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-reads a server-rendered page on a timer, while its tab is visible. */
export function Refresh({ every = 30 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, every * 1000);
    return () => clearInterval(t);
  }, [router, every]);
  return null;
}
