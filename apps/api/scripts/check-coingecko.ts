// Live check of every CoinGecko call the app makes, from apps/api: `npx tsx scripts/check-coingecko.ts`.
// Reads COINGECKO_API_KEY and COINGECKO_PLAN from .dev.vars and never prints the key.
import { readFileSync } from "node:fs";
import { coingeckoFunding, coingeckoPrices, coingeckoRows, setCoingecko } from "../src/market/coingecko";

const vars: Record<string, string> = {};
for (const line of readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").split(/\r?\n/)) {
  const at = line.indexOf("=");
  if (at > 0 && !line.startsWith("#")) vars[line.slice(0, at).trim()] = line.slice(at + 1).trim().replaceAll('"', "");
}
if (!vars.COINGECKO_API_KEY) {
  console.error("COINGECKO_API_KEY is not set in apps/api/.dev.vars");
  process.exit(1);
}
setCoingecko(vars.COINGECKO_API_KEY, vars.COINGECKO_PLAN);
console.log(`plan: ${vars.COINGECKO_PLAN === "demo" ? "demo" : "pro"}`);

const SYMS = ["SOL", "ETH", "BTC"];
// Same ranges the app asks for (GRANULARITY_HOURS in src/market/candles.ts): [candle seconds, hours].
const RANGES: [number, number][] = [
  [60, 2],
  [300, 6],
  [900, 24],
  [3600, 280],
  [86400, 1600],
];
const prices: Record<string, number> = {};
let failed = 0;

async function check(name: string, run: () => Promise<string>) {
  try {
    console.log(`ok    ${name}: ${await run()}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${(e as Error).message}`);
  }
}

await check("prices", async () => {
  Object.assign(prices, await coingeckoPrices());
  const missing = SYMS.filter((s) => !(prices[s]! > 0));
  if (missing.length) throw new Error(`no price for ${missing.join(", ")}`);
  return SYMS.map((s) => `${s} ${prices[s]!.toFixed(2)}`).join(", ");
});

const now = Math.floor(Date.now() / 1000);
for (const sym of SYMS) {
  for (const [g, hours] of RANGES) {
    await check(`candles ${sym} ${g}s`, async () => {
      const rows = await coingeckoRows(sym, now - hours * 3600, now, g);
      const newest = rows[0];
      if (!newest) throw new Error("no candles");
      const close = newest[4]!;
      const off = prices[sym]! > 0 ? Math.abs(close / prices[sym]! - 1) : 0;
      if (off > 0.03) throw new Error(`last close ${close} is ${(off * 100).toFixed(1)}% away from the token price`);
      const age = Math.round((now - newest[0]!) / 60);
      return `${rows.length} of about ${Math.floor((hours * 3600) / g)}, newest ${age} min old, close ${close.toFixed(2)}`;
    });
  }
}

await check("funding", async () => {
  const f = await coingeckoFunding(SYMS);
  const text = SYMS.map((s) => `${s}: ${f[s]!.map((q) => `${q.label} ${(q.perH * 100).toFixed(4)}%/h`).join(", ")}`).join(" | ");
  const few = SYMS.filter((s) => f[s]!.length < 3);
  if (few.length) throw new Error(`fewer than 3 exchanges for ${few.join(", ")}. ${text}`);
  return text;
});

console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exitCode = failed ? 1 : 0;
