// Robinhood Chain (4663) addresses Imperion reads. Each one was taken from a primary source and checked on the live chain;
// how is written down in docs/ADDRESSES.md. Lowercase is the stored form; compare with sameAddress().

/** Morpho's lending protocol on Robinhood Chain (docs.morpho.org, contract addresses, Robinhood Chain). */
export const MORPHO = {
  blue: "0x9d53d5e3bd5e8d4cbfa6db1ca238aea02e651010",
  adaptiveCurveIrm: "0x2bd3d5965b26b51814ac95127b2b80dd6ccc0fa1",
  oracleFactory: "0xb7c16f6f8cf531447bf27ca7220f981e79c9cdf2",
} as const;

/** The block of the first event Morpho's contract ever emitted on Robinhood Chain (its owner being set at deployment). */
export const MORPHO_FIRST_BLOCK = 286n;

/** The real USDG token: 6 decimals. */
export const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168" as const;
export const USDG_DECIMALS = 6;

export interface MarginToken {
  symbol: string;
  token: `0x${string}`;
  decimals: number;
  /** Chainlink USD feed used for margin value: the 24/7 feed where the stock has one */
  feed: `0x${string}`;
  feedHours: "24/7" | "24/5";
}

/** Robinhood stock tokens accepted as margin, valued on Chainlink. */
export const MARGIN_TOKENS: MarginToken[] = [
  { symbol: "NVDA", token: "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec", decimals: 18, feed: "0x321a36e441dfbada01aa6f9884f14a344e133d1f", feedHours: "24/7" },
  { symbol: "TSLA", token: "0x322f0929c4625ed5bad873c95208d54e1c003b2d", decimals: 18, feed: "0x39edf5ef54150a30d2c4f1b982fbb8f93050bc37", feedHours: "24/7" },
  { symbol: "SPY", token: "0x117cc2133c37b721f49de2a7a74833232b3b4c0c", decimals: 18, feed: "0x319724394d3a0e3669269846abe664cd621f9f6a", feedHours: "24/5" },
];

/** Chainlink USDG / USD. */
export const FEED_USDG_USD = "0x61b7e5650328764b076a108eff5fa7282a1b9ad2" as const;

const ADDR = /^0x[0-9a-fA-F]{40}$/;
export const isAddress = (s: unknown): s is `0x${string}` => typeof s === "string" && ADDR.test(s);
/** The stored form of an address: lowercase. */
export const normalizeAddress = (s: string): `0x${string}` => s.toLowerCase() as `0x${string}`;
/** Case-insensitive address equality; exact string equality when either side is not an address. */
export const sameAddress = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (!a || !b) return false;
  return isAddress(a) && isAddress(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
};
