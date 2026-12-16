import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Prose } from "@/components/Prose";
import { readDoc } from "@/lib/md";

// The builder guides: the same files the repository keeps in /docs, drawn as pages at build time.
const DOCS = {
  sdk: { file: "SDK.md", kicker: "Builders", side: "imperion-sdk", title: <>The <em>SDK.</em></>, deck: "Every rate, quote and transaction the site uses, as typed TypeScript calls. Read Morpho straight from the chain and prepare unsigned transactions for a user's own wallet.", meta: "The Imperion SDK: Morpho's USDG rates, Imperion's quotes and unsigned transactions as typed TypeScript calls." },
  mcp: { file: "MCP.md", kicker: "Builders", side: "imperion-mcp", title: <>The <em>MCP server.</em></>, deck: "Lets an AI agent read the real rates, quote a lock, an earn position or a cap, and prepare the transactions. It never holds a key and never sends anything.", meta: "The Imperion MCP server: tools for AI agents to read rates, quote and prepare unsigned transactions." },
  api: { file: "API.md", kicker: "Builders", side: "Engine API", title: <>The <em>API.</em></>, deck: "The engine's public routes: the rate board, history, the curve, quotes, pools, vaults, positions and the burn log, all read only.", meta: "The Imperion engine API: every public read-only route, with what each one returns." },
} as const;
type Key = keyof typeof DOCS;

export const dynamicParams = false;
export function generateStaticParams() {
  return (Object.keys(DOCS) as Key[]).map((doc) => ({ doc }));
}

export async function generateMetadata({ params }: { params: Promise<{ doc: string }> }): Promise<Metadata> {
  const d = DOCS[(await params).doc as Key];
  const key = (await params).doc;
  return d ? { title: key === "mcp" ? "MCP server" : key.toUpperCase(), description: d.meta } : {};
}

export default async function Doc({ params }: { params: Promise<{ doc: string }> }) {
  const d = DOCS[(await params).doc as Key];
  if (!d) notFound();
  const doc = readDoc(d.file);
  const parts = [{ id: "start", title: "Start here", body: doc.intro }, ...doc.parts];
  return <Prose kicker={d.kicker} side={d.side} title={d.title} deck={d.deck} parts={parts} />;
}
