import type { ReactNode } from "react";
import { PageHead } from "./PageHead";

export interface Part {
  id: string;
  title: string;
  body: ReactNode;
}

/** A long-text page: the page head, an index beside the text, and one ruled section per part. */
export function Prose({ kicker, side, title, deck, parts, plate }: { kicker: string; side: string; title: ReactNode; deck: string; parts: Part[]; plate?: boolean }) {
  return (
    <main id="main" className={plate ? "pg plate" : "pg"}>
      <div className="pg-in">
        <PageHead kicker={kicker} side={side} title={title}><p className="deck">{deck}</p></PageHead>
        <div className="prose">
          <aside aria-label="On this page">
            <span className="mono">On this page</span>
            <ol>{parts.map((p) => <li key={p.id}><a href={`#${p.id}`}>{p.title}</a></li>)}</ol>
          </aside>
          <article>
            {parts.map((p) => (
              <section key={p.id} id={p.id}>
                <h2>{p.title}</h2>
                {p.body}
              </section>
            ))}
          </article>
        </div>
      </div>
    </main>
  );
}
