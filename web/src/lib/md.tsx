import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import type { Part } from "@/components/Prose";
import { SITE } from "@/lib/routes";

/** The builder guides in /docs, read once at build time and drawn in the site's own type: headings become the
 *  page's sections, and text, lists, tables and code are rendered from the markdown the repository keeps. */

const ROOT = join(process.cwd(), "..", "protocol", "docs");

export function readDoc(file: string): { title: string; intro: ReactNode; parts: Part[] } {
  // the guides say "https://<engine host>/api"; on the site that is this site's own read-only engine route
  const src = readFileSync(join(ROOT, file), "utf8").replace(/\r\n/g, "\n").replaceAll("https://<engine host>/api", `${SITE.url}/api/engine`);
  const lines = src.split("\n");
  const title = (lines.shift() ?? "").replace(/^#\s+/, "").replace(/`/g, "");
  const chunks: { title: string; body: string[] }[] = [{ title: "", body: [] }];
  let fence = false;
  for (const l of lines) {
    if (l.startsWith("```")) fence = !fence;
    if (!fence && l.startsWith("## ")) chunks.push({ title: l.slice(3).trim(), body: [] });
    else chunks[chunks.length - 1]!.body.push(l);
  }
  const used = new Set<string>();
  const slug = (t: string) => {
    let s = t.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "part";
    while (used.has(s)) s += "-";
    used.add(s);
    return s;
  };
  const [first, ...rest] = chunks;
  return {
    title,
    intro: blocks(first!.body),
    parts: rest.map((c) => ({ id: slug(c.title), title: c.title.replace(/`/g, ""), body: blocks(c.body) })),
  };
}

/** Inline text: `code`, **bold**, [links](url). */
function inline(t: string, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(t))) {
    if (m.index > last) out.push(t.slice(last, m.index));
    const k = `${key}-${i++}`;
    if (m[1] !== undefined) out.push(<code key={k} className="ic-code">{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<b key={k}>{inline(m[2], i)}</b>);
    else {
      const href = m[4]!;
      const doc = href.match(/^([A-Z]+)\.md(#.*)?$/);
      const to = doc ? (DOC_PAGES[doc[1]!] ?? null) : href;
      out.push(to ? <a key={k} className="lnk" href={to + (doc?.[2] ?? "")}>{m[3]}</a> : m[3]);
    }
    last = re.lastIndex;
  }
  if (last < t.length) out.push(t.slice(last));
  // "see API.md" in running text points at the page that holds it
  return out.flatMap((n, j): ReactNode[] =>
    typeof n === "string"
      ? n.split(/\b(SDK\.md|MCP\.md|API\.md)\b/).map((s, q) => (q % 2 ? <a key={`${key}-d${j}-${q}`} className="lnk" href={DOC_PAGES[s.slice(0, 3)]!}>{DOC_NAMES[s.slice(0, 3)]}</a> : s))
      : [n],
  );
}

const DOC_PAGES: Record<string, string> = { SDK: "/docs/sdk", MCP: "/docs/mcp", API: "/docs/api" };
const DOC_NAMES: Record<string, string> = { SDK: "the SDK page", MCP: "the MCP page", API: "the API page" };

function blocks(lines: string[]): ReactNode {
  const out: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (!l.trim()) {
      i++;
      continue;
    }
    if (l.startsWith("```")) {
      const lang = l.slice(3).trim();
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i++]!);
      i++;
      out.push(
        <div key={k++} className="doc-code">
          {lang ? <span className="mono">{lang}</span> : null}
          <pre>{code.join("\n")}</pre>
        </div>,
      );
      continue;
    }
    if (l.startsWith("### ")) {
      out.push(<h3 key={k++} className="doc-h3">{inline(l.slice(4), k)}</h3>);
      i++;
      continue;
    }
    if (l.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith("|")) {
        const cells = lines[i]!.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
        if (!cells.every((c) => /^:?-{3,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      out.push(
        <div key={k++} className="doc-tbl">
          <table>
            <thead><tr>{head!.map((c, j) => <th key={j}>{inline(c, j)}</th>)}</tr></thead>
            <tbody>{body.map((r, q) => <tr key={q}>{r.map((c, j) => <td key={j}>{inline(c, q * 10 + j)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*[-*] /.test(l)) {
      const items: string[] = [];
      while (i < lines.length && (/^\s*[-*] /.test(lines[i]!) || (/^\s{2,}\S/.test(lines[i]!) && items.length))) {
        const x = lines[i]!;
        if (/^\s*[-*] /.test(x)) items.push(x.replace(/^\s*[-*] /, ""));
        else items[items.length - 1] += " " + x.trim();
        i++;
      }
      out.push(<ul key={k++} className="doc-ul">{items.map((t, j) => <li key={j}>{inline(t, j)}</li>)}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(```|### |\||\s*[-*] )/.test(lines[i]!)) para.push(lines[i++]!.trim());
    out.push(<p key={k++}>{inline(para.join(" "), k)}</p>);
  }
  return <>{out}</>;
}
