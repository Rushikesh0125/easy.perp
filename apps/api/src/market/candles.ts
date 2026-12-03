/* Coinbase public candles (no key), cached at the edge. No Workers-only imports, so tests can load it. */
import { type Candle, fromCoinbase } from "@easyperp/core";

export const PRODUCTS: Record<string, string> = { SOL: "SOL-USD", ETH: "ETH-USD", BTC: "BTC-USD" };

/** 15-minute closes for the last `hours` hours (max 75h per Coinbase request). */
export async function fetchCandles(sym: string, hours = 24, granularity = 900): Promise<Candle[]> {
  const end = Math.floor(Date.now() / 1000);
  return fetchCandleRange(sym, end - hours * 3600, end, granularity);
}

/** Candles between two times (unix seconds; at most 300 candles per Coinbase request). */
export async function fetchCandleRange(sym: string, start: number, end: number, granularity = 900): Promise<Candle[]> {
  const product = PRODUCTS[sym];
  if (!product) throw new Error("unknown market");
  const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=${granularity}&start=${start}&end=${end}`;
  const r = await fetch(url, { headers: { "user-agent": "easyperp/0.1", accept: "application/json" } });
  if (!r.ok) throw new Error(`candles ${r.status}`);
  return fromCoinbase((await r.json()) as number[][]);
}

/** Edge-cached candles. `caches` is undefined outside Workers (tests), so fall through. */
/** Allowed candle sizes (seconds) and how many hours of each we serve (≤ 300 candles per Coinbase request). */
export const GRANULARITY_HOURS: Record<number, number> = { 60: 2, 300: 6, 900: 24, 3600: 280, 86400: 1600 };

export async function cachedCandles(sym: string, granularity = 900): Promise<Candle[]> {
  const hours = GRANULARITY_HOURS[granularity] ?? 24;
  const g = GRANULARITY_HOURS[granularity] ? granularity : 900;
  const key = new Request(`https://cache.easyperp/candles/${sym}/${g}`);
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null;
  const hit = await cache?.match(key);
  if (hit) return (await hit.json()) as Candle[];
  const candles = await fetchCandles(sym, hours, g);
  // Shorter candles go stale sooner.
  await cache?.put(
    key,
    new Response(JSON.stringify(candles), { headers: { "cache-control": `max-age=${Math.min(60, g / 5)}` } }),
  );
  return candles;
}
