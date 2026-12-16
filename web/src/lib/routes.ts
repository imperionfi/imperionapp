/** Names, links and the page list, in one place. */
export const SITE = {
  name: "Imperion",
  url: (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, ""),
  line: "Fixed rates on Robinhood Chain",
  description: "Lock the rate of a Morpho USDG loan, earn a fixed rate or cap what you pay, for 7, 30, 90 or 180 days on Robinhood Chain.",
  github: process.env.NEXT_PUBLIC_GITHUB_URL || "",
  x: process.env.NEXT_PUBLIC_X_URL || "",
  buy: process.env.NEXT_PUBLIC_BUY_URL || "",
};

export const NAV = [
  { href: "/markets", label: "Rates" },
  { href: "/loan", label: "Borrow" },
  { href: "/lock", label: "Lock" },
  { href: "/earn", label: "Earn" },
  { href: "/caps", label: "Caps" },
  { href: "/liquidity", label: "Liquidity" },
  { href: "/token", label: "Token" },
] as const;

export const GROUPS = [
  { title: "Fix a rate", links: [
    { href: "/loan", label: "Fixed-rate loan" }, { href: "/lock", label: "Lock your rate" }, { href: "/earn", label: "Earn a fixed rate" },
    { href: "/caps", label: "Rate caps" }, { href: "/orders", label: "Limit orders" }, { href: "/liquidity", label: "Provide liquidity" },
  ] },
  { title: "Read the market", links: [
    { href: "/markets", label: "Rate board" }, { href: "/curve", label: "Rate curve" }, { href: "/portfolio", label: "Portfolio" },
    { href: "/practice", label: "Practice mode" }, { href: "/token", label: "$IMPRN" },
  ] },
  { title: "Build and verify", links: [
    { href: "/docs/sdk", label: "SDK" }, { href: "/docs/mcp", label: "MCP server" }, { href: "/docs/api", label: "API" },
    { href: "/contracts", label: "Contracts" }, { href: "/status", label: "Status" },
  ] },
  { title: "Legal", links: [{ href: "/legal/risk", label: "Risk" }, { href: "/legal/terms", label: "Terms" }, { href: "/legal/privacy", label: "Privacy" }] },
] as const;

export const NOT_LIVE = "Opens when the contracts are live";

/** The terms Imperion runs, in days. No pool runs longer than 180. */
export const TERM_DAYS = [7, 30, 90, 180] as const;
