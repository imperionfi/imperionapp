"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";

/** Back to where the visitor came from on this site, or home when the page was opened directly. */
export function BackLink() {
  const router = useRouter();
  return (
    <Link
      href="/"
      className="ph-back mono"
      onClick={(e) => {
        const fromHere = typeof document !== "undefined" && document.referrer.startsWith(window.location.origin) && window.history.length > 1;
        if (!fromHere) return;
        e.preventDefault();
        router.back();
      }}
    >
      <span aria-hidden="true">&larr;</span> Back
    </Link>
  );
}
