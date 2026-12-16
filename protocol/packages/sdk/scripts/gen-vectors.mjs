// Writes test vectors computed by the SDK's Morpho math to contracts/test/vectors/, where a forge test checks that
// Solidity computes the same numbers. Run after building the SDK: node scripts/gen-vectors.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { accrue, borrowIndex, supplyIndex } from "../dist/morpho.js";

let seed = 7n;
const rnd = (max) => {
  seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n);
  return max === 0n ? 0n : seed % max;
};
const out = [];
for (let i = 0; i < 64; i++) {
  const sa = rnd(10n ** 15n) + 1n;
  const ba = rnd(sa);
  const m = { totalSupplyAssets: sa, totalSupplyShares: sa * 10n ** 6n - rnd(sa), totalBorrowAssets: ba, totalBorrowShares: ba * 10n ** 6n - rnd(ba + 1n), lastUpdate: 1_000_000n, fee: i % 3 === 0 ? 0n : rnd(25n * 10n ** 16n) };
  const rate = rnd(63419583967n); // up to 200% a year per second
  const dt = rnd(90n * 86400n);
  const e = accrue(m, rate, m.lastUpdate + dt);
  out.push({ ...Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.toString()])), rate: rate.toString(), dt: dt.toString(), borrowIndex: borrowIndex(e).toString(), supplyIndex: supplyIndex(e).toString(), tsa: e.totalSupplyAssets.toString(), tss: e.totalSupplyShares.toString(), tba: e.totalBorrowAssets.toString() });
}
mkdirSync(new URL("../../../contracts/test/vectors/", import.meta.url), { recursive: true });
writeFileSync(new URL("../../../contracts/test/vectors/morpho.json", import.meta.url), JSON.stringify({ cases: out }, null, 1));
console.log(`wrote ${out.length} cases`);

// cap prices
import { capRate, cdf, expNeg } from "../dist/caps.js";
const caps = [];
for (let i = 0; i < 48; i++) {
  const forward = rnd(3n * 10n ** 17n);
  const strike = rnd(4n * 10n ** 17n);
  const vol = rnd(10n ** 18n) + 10n ** 16n;
  const term = [604800n, 2592000n, 7776000n, 15552000n][i % 4];
  caps.push({ forward: forward.toString(), strike: strike.toString(), vol: vol.toString(), term: term.toString(), rate: capRate(forward, strike, vol, term).toString() });
}
const misc = [0n, 1n, 5n * 10n ** 17n, 10n ** 18n, 3n * 10n ** 18n, 7n * 10n ** 18n].map((x) => ({ x: x.toString(), cdf: cdf(x).toString(), cdfNeg: cdf(-x).toString(), exp: expNeg(x).toString() }));
writeFileSync(new URL("../../../contracts/test/vectors/caps.json", import.meta.url), JSON.stringify({ cases: caps, misc }, null, 1));
console.log(`wrote ${caps.length} cap cases`);
