"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { GROUPS, NAV } from "@/lib/routes";
import { Arrow, useMagnetic } from "./ui/Button";
import { Mark } from "./ui/Mark";
import { Social, type SocialLinks } from "./ui/Social";
import { ConnectButton } from "./Wallet";

/** Steps aside while reading down, returns on the way up, and turns light over the black sheet. */
function useNavMood(path: string) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const dark = document.querySelector(".dark");
    let last = scrollY;
    const update = () => {
      const y = scrollY;
      if (Math.abs(y - last) > 6) {
        el.toggleAttribute("data-away", y > last && y > innerHeight * 0.5);
        last = y;
      }
      el.toggleAttribute("data-solid", path !== "/" && y > 30);
      const r = dark?.getBoundingClientRect();
      el.toggleAttribute("data-on-dark", !!r && r.top < 50 && r.bottom > 50);
    };
    el.removeAttribute("data-away");
    update();
    addEventListener("scroll", update, { passive: true });
    return () => removeEventListener("scroll", update);
  }, [path]);
  return ref;
}

function Pill({ path }: { path: string }) {
  const list = useRef<HTMLUListElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [box, setBox] = useState<{ x: number; w: number } | null>(null);
  const active = NAV.find((n) => path.startsWith(n.href))?.href ?? null;
  const target = hover ?? active;

  useEffect(() => {
    const measure = () => {
      const el = target && list.current?.querySelector<HTMLElement>(`[data-id="${target}"]`);
      setBox(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
    };
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [target]);

  return (
    <nav className="pill" aria-label="Main" onPointerLeave={() => setHover(null)}>
      <ul ref={list}>
        <li className="pill-mark" role="presentation" style={box ? { transform: `translateX(${box.x}px)`, width: box.w, opacity: 1 } : { opacity: 0 }} />
        {NAV.map((n) => (
          <li key={n.href} data-id={n.href} onPointerEnter={() => setHover(n.href)}>
            <Link href={n.href} aria-current={active === n.href ? "page" : undefined}>{n.label}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function Nav({ links }: { links: SocialLinks }) {
  const path = usePathname();
  const home = path === "/";
  const bar = useNavMood(path);
  const menu = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const launch = useMagnetic<HTMLAnchorElement>();
  const close = useCallback(() => menu.current?.close(), []);
  useEffect(close, [path, close]);

  return (
    <>
      <header ref={bar} className="nav" data-nav>
        <Link href="/" className="brand" aria-label="Imperion, home">
          <Mark />
          <span className="display">Imperion</span>
        </Link>
        <Pill path={path} />
        <div className="nav-actions">
          <Social links={links} />
          <button type="button" className="menu-toggle" aria-expanded={open} aria-controls="menu" onClick={() => (menu.current?.showModal(), setOpen(true))}>Menu</button>
          {home ? (
            <Link ref={launch} href="/lock" className="btn btn-small" data-tone="solid"><span>Launch app</span><Arrow /></Link>
          ) : (
            <ConnectButton />
          )}
        </div>
      </header>
      <dialog ref={menu} id="menu" className="menu" aria-label="Menu" data-lenis-prevent onClose={() => setOpen(false)}>
        <button type="button" className="menu-toggle" onClick={close}>Close</button>
        <div className="menu-groups">
          {GROUPS.map((g) => (
            <div key={g.title}>
              <h2>{g.title}</h2>
              <ul>{g.links.map((l) => <li key={l.href}><Link className="display" href={l.href} onClick={close}>{l.label}</Link></li>)}</ul>
            </div>
          ))}
        </div>
        <Social links={links} />
      </dialog>
    </>
  );
}
