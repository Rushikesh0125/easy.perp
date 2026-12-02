/* Pull hourly funding history from Hyperliquid's public API for the funding-vault simulation.
 * Usage: tsx scripts/fetch-hl-funding.ts [--days 180] [--coins BTC,ETH,xyz:NVDA,...] [--out hl-funding.json]
 * Stock perps live on the builder-deployed "xyz" market: use the xyz: prefix.
 * Writes scripts/.cache/hl-funding.json: { start, hours, coins: { [coin]: hourly rate[] } } (rate per hour, aligned). */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
const DAYS = Number(arg("days", "180"));
const COINS = arg("coins", "BTC,ETH,SOL,HYPE,DOGE,kPEPE,WIF,FARTCOIN").split(",");
const H = 3_600_000;

async function history(coin: string, startMs: number, endMs: number) {
  const out = new Map<number, number>();
  let t = startMs;
  while (t < endMs) {
    const r = await fetch("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "fundingHistory", coin, startTime: t, endTime: endMs }),
    });
    if (r.status === 429) {
      await new Promise((res) => setTimeout(res, 5000)); // rate limited: wait, then retry the same page
      continue;
    }
    if (!r.ok) throw new Error(`${coin}: ${r.status}`);
    await new Promise((res) => setTimeout(res, 400));
    const rows = (await r.json()) as { fundingRate: string; time: number }[];
    if (!rows.length) break;
    for (const x of rows) out.set(Math.round(x.time / H), Number(x.fundingRate));
    t = rows[rows.length - 1]!.time + 1;
    if (rows.length < 2) break;
  }
  return out;
}

const end = Math.floor(Date.now() / H) * H;
const start = end - DAYS * 24 * H;
const hours = DAYS * 24;
const coins: Record<string, number[]> = {};
for (const c of COINS) {
  const m = await history(c, start, end);
  let last = 0;
  coins[c] = Array.from({ length: hours }, (_, i) => {
    const v = m.get(start / H + i + 1);
    if (v != null) last = v;
    return Number(last.toPrecision(4));
  });
  console.log(`${c}: ${m.size} hourly rates`);
}
mkdirSync(join(HERE, ".cache"), { recursive: true });
writeFileSync(join(HERE, ".cache", arg("out", "hl-funding.json")), JSON.stringify({ start, hours, coins }));
console.log(`Wrote ${hours} hours × ${COINS.length} coins`);
