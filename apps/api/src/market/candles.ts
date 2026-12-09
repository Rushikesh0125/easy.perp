/* Price history, cached at the edge. CoinGecko's Solana pool OHLCV first when a key is set (src/market/coingecko.ts),
   then Coinbase public candles. No Workers-only imports, so tests can load it. */
import { type Candle, fromCoinbase } from "@easyperp/core";
import { coingeckoOn, coingeckoRows } from "./coingecko";

export type CandleSource = "coingecko" | "coinbase";
export type CandleSet = { source: CandleSource; candles: Candle[] };

export const PRODUCTS: Record<string, string> = { SOL: "SOL-USD", ETH: "ETH-USD", BTC: "BTC-USD" };

/** 15-minute closes for the last `hours` hours (max 75h per Coinbase request). */
export async function fetchCandles(sym: string, hours = 24, granularity = 900): Promise<Candle[]> {
  const end = Math.floor(Date.now() / 1000);
  return fetchCandleRange(sym, end - hours * 3600, end, granularity);
}

/** Candles between two times (unix seconds; at most 300 candles per Coinbase request). */
export async function fetchCandleRange(sym: string, start: number, end: number, granularity = 900): Promise<Candle[]> {
  return (await fetchCandleSet(sym, start, end, granularity)).candles;
}

/** Same as fetchCandleRange, and says which source answered (shown in the app as data attribution). */
export async function fetchCandleSet(sym: string, start: number, end: number, granularity = 900): Promise<CandleSet> {
  const product = PRODUCTS[sym];
  if (!product) throw new Error("unknown market");
  if (coingeckoOn()) {
    const rows = await coingeckoRows(sym, start, end, granularity).catch((e) => {
      console.warn(`candles from coingecko ${sym} ${granularity}: ${(e as Error).message}`);
      return null;
    });
    if (rows?.length) return { source: "coingecko", candles: fromCoinbase(rows) };
  }
  const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=${granularity}&start=${start}&end=${end}`;
  const r = await fetch(url, { headers: { "user-agent": "easyperp/0.1", accept: "application/json" } });
  if (!r.ok) throw new Error(`candles ${r.status}`);
  return { source: "coinbase", candles: fromCoinbase((await r.json()) as number[][]) };
}

/** Edge-cached candles. `caches` is undefined outside Workers (tests), so fall through. */
/** Allowed candle sizes (seconds) and how many hours of each we serve (≤ 300 candles per Coinbase request). */
export const GRANULARITY_HOURS: Record<number, number> = { 60: 2, 300: 6, 900: 24, 3600: 280, 86400: 1600 };

export async function cachedCandles(sym: string, granularity = 900): Promise<Candle[]> {
  return (await cachedCandleSet(sym, granularity)).candles;
}

export async function cachedCandleSet(sym: string, granularity = 900): Promise<CandleSet> {
  const hours = GRANULARITY_HOURS[granularity] ?? 24;
  const g = GRANULARITY_HOURS[granularity] ? granularity : 900;
  const key = new Request(`https://cache.easyperp/candleset/${sym}/${g}`);
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null;
  const hit = await cache?.match(key);
  if (hit) return (await hit.json()) as CandleSet;
  const end = Math.floor(Date.now() / 1000);
  const set = await fetchCandleSet(sym, end - hours * 3600, end, g);
  // Shorter candles go stale sooner.
  await cache?.put(
    key,
    new Response(JSON.stringify(set), { headers: { "cache-control": `max-age=${Math.min(60, g / 5)}` } }),
  );
  return set;
}

/** Indicator history per chart view: enough candles to warm up a 50/200 EMA. Key = the view's span (hours to the
    right of Now): 15m, 1h, 4h (built from 1h, Coinbase has no 4h) and 1d candles. */
export const IND_VIEWS: Record<number, { candleH: number; g: number; requests: number }> = {
  4: { candleH: 0.25, g: 900, requests: 1 },
  16: { candleH: 1, g: 3600, requests: 1 },
  64: { candleH: 4, g: 3600, requests: 3 },
  384: { candleH: 24, g: 86400, requests: 1 },
};

/** Up to 299 candles per request, newest request last, oldest first; edge-cached briefly. */
export async function indicatorCandles(sym: string, span: number): Promise<Candle[]> {
  const v = IND_VIEWS[span];
  if (!v) throw new Error("unknown view");
  const key = new Request(`https://cache.easyperp/indcandles/${sym}/${span}`);
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null;
  const hit = await cache?.match(key);
  if (hit) return (await hit.json()) as Candle[];
  const end = Math.floor(Date.now() / 1000);
  const per = 299 * v.g;
  const ranges = Array.from(
    { length: v.requests },
    (_x, i) => [end - per * (v.requests - i), end - per * (v.requests - i - 1)] as const,
  );
  const parts = await Promise.all(ranges.map(([a, b]) => fetchCandleRange(sym, a, b, v.g)));
  const seen = new Set<number>();
  const candles = parts.flat().filter((c) => !seen.has(c[0]) && seen.add(c[0]));
  candles.sort((a, b) => a[0] - b[0]);
  await cache?.put(
    key,
    new Response(JSON.stringify(candles), { headers: { "cache-control": `max-age=${v.g >= 86400 ? 300 : 60}` } }),
  );
  return candles;
}
