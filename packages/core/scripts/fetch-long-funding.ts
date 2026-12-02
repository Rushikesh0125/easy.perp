/* Long funding history for the funding-vault stress test.
 *  - Crypto (BTC, ETH, SOL): Binance USDT-perp 8-hour funding from 2020 until Hyperliquid's perps start (May 2023),
 *    then Hyperliquid hourly. Binance's 8h rate is spread evenly over its 8 hours. Both venues rest at ~11%/yr.
 *  - Stocks (Hyperliquid "xyz" perps): hourly since launch (Nov 2025).
 * Writes scripts/.cache/funding-long.json: { start, hours, coins: { [coin]: { from: hourIndex, rates: number[] } } }
 * where rates are per hour and index 0 = `start`. Usage: tsx scripts/fetch-long-funding.ts */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const H = 3_600_000;
const START = Date.UTC(2020, 0, 1);
const END = Math.floor(Date.now() / H) * H;
const HOURS = (END - START) / H;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function binance(sym: string, until: number) {
  const out = new Map<number, number>(); // hour index → hourly rate
  let t = START;
  while (t < until) {
    const r = await fetch(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${sym}USDT&startTime=${t}&limit=1000`);
    if (r.status === 429 || r.status === 418) {
      await sleep(10_000);
      continue;
    }
    if (!r.ok) throw new Error(`binance ${sym} ${r.status}`);
    const rows = (await r.json()) as { fundingTime: number; fundingRate: string }[];
    if (!rows.length) break;
    for (const x of rows) {
      // The rate paid at fundingTime covers the previous 8 hours.
      const end = Math.round(x.fundingTime / H);
      for (let k = 0; k < 8; k++) out.set(end - k - START / H, Number(x.fundingRate) / 8);
    }
    t = rows[rows.length - 1]!.fundingTime + 1;
    await sleep(300);
  }
  return out;
}

async function hyperliquid(coin: string, from: number) {
  const out = new Map<number, number>();
  let t = from;
  while (t < END) {
    const r = await fetch("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "fundingHistory", coin, startTime: t, endTime: END }),
    });
    if (r.status === 429) {
      await sleep(5000);
      continue;
    }
    if (!r.ok) throw new Error(`hl ${coin} ${r.status}`);
    const rows = (await r.json()) as { fundingRate: string; time: number }[];
    if (!rows.length) break;
    for (const x of rows) out.set(Math.round(x.time / H) - START / H, Number(x.fundingRate));
    t = rows[rows.length - 1]!.time + 1;
    if (rows.length < 2) break;
    await sleep(400);
  }
  return out;
}

function series(m: Map<number, number>) {
  const idx = [...m.keys()].sort((a, b) => a - b);
  const from = Math.max(0, idx[0]!);
  let last = m.get(idx[0]!)!;
  const rates = Array.from({ length: HOURS - from }, (_, i) => {
    const v = m.get(from + i);
    if (v != null) last = v;
    return Number(last.toPrecision(4));
  });
  return { from, rates };
}

const coins: Record<string, { from: number; rates: number[] }> = {};
const HL_START = Date.UTC(2023, 4, 12);
for (const c of ["BTC", "ETH", "SOL"]) {
  const b = await binance(c, HL_START);
  const h = await hyperliquid(c, HL_START);
  for (const [k, v] of h) b.set(k, v); // Hyperliquid wins where both exist
  for (const k of [...b.keys()]) if (k >= HOURS || k < 0) b.delete(k);
  coins[c] = series(b);
  console.log(`${c}: ${coins[c].rates.length.toLocaleString()} hours from ${new Date(START + coins[c].from * H).toISOString().slice(0, 10)}`);
}
for (const s of ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA", "XYZ100"]) {
  const h = await hyperliquid(`xyz:${s}`, Date.UTC(2025, 9, 1));
  coins[s] = series(h);
  console.log(`${s}: ${coins[s].rates.length.toLocaleString()} hours from ${new Date(START + coins[s].from * H).toISOString().slice(0, 10)}`);
}
mkdirSync(join(HERE, ".cache"), { recursive: true });
writeFileSync(join(HERE, ".cache", "funding-long.json"), JSON.stringify({ start: START, hours: HOURS, coins }));
console.log(`Wrote ${HOURS.toLocaleString()} hours`);
