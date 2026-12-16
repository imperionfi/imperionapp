import Link from "next/link";
import { CopyCa } from "@/components/CopyCa";
import { GROUPS, SITE } from "@/lib/routes";
import { getSettings } from "@/lib/settings";

export async function Footer() {
  const { ca, x, github } = await getSettings();
  return (
    <footer className="footer">
      <p className="display">Imperion</p>
      <div className="footer-groups">
        {GROUPS.map((g) => (
          <div key={g.title}>
            <h2>{g.title}</h2>
            <ul>{g.links.map((l) => <li key={l.href}><Link href={l.href}>{l.label}</Link></li>)}</ul>
          </div>
        ))}
      </div>
      {ca || x || github ? (
        <div className="footer-links">
          {x ? <a href={x} target="_blank" rel="noopener noreferrer">X</a> : null}
          {github ? <a href={github} target="_blank" rel="noopener noreferrer">GitHub</a> : null}
          {ca ? <CopyCa ca={ca} /> : null}
        </div>
      ) : null}
      <p className="footer-risk">
        Imperion is experimental software and its contracts have not been audited. Rates move, positions can be liquidated and tokens can lose all of their value. Nothing here is advice or a promise of a return.
      </p>
      <p className="footer-credit">
        © 2026 {SITE.name}.{" "}
        Protocol forked from <a href="https://github.com/AnnumFi/Annum">Annum</a>, MIT.
      </p>
    </footer>
  );
}
