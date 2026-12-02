/* Real price history → the chart's format (t in hours relative to now, newest last). */
import type { Pt } from "./types";

/** Candle as [unixSeconds, close, open, high, low]. Close stays at index 1 so older [t, close] data still works. */
export type Candle = [number, number, number?, number?, number?];

/** Coinbase /candles rows are [time, low, high, open, close, volume], newest first. */
export function fromCoinbase(rows: number[][]): Candle[] {
  return rows
    .filter((r) => Array.isArray(r) && r.length >= 5 && Number.isFinite(r[0]) && Number.isFinite(r[4]))
    .map((r) => [r[0]!, r[4]!, r[3]!, r[2]!, r[1]!] as Candle)
    .sort((a, b) => a[0] - b[0]);
}

/** History for the chart: the last `hours` of candles (t = candle start, p = close), ending at the live price at t = 0. */
export function toHist(candles: Candle[], nowSec: number, livePrice: number, hours = 12): Pt[] {
  const out = candles
    .map(([t, p, o, h, l]): Pt => {
      const q: Pt = { t: +((t - nowSec) / 3600).toFixed(4), p };
      if (Number.isFinite(o) && Number.isFinite(h) && Number.isFinite(l)) Object.assign(q, { o, h, l });
      return q;
    })
    .filter((q) => q.t >= -hours - 0.25 && q.t < 0);
  out.push({ t: 0, p: livePrice });
  return out;
}

/** Percent change over the candles' span (e.g. 24h). */
export function changePct(candles: Candle[], livePrice: number) {
  const first = candles[0]?.[1];
  return first ? +(((livePrice - first) / first) * 100).toFixed(1) : 0;
}

/** Typical 4h move from candle closes (stdev of returns scaled to 4h), clamped to a sane range. */
export function vol4hFrom(candles: Candle[], fallback: number) {
  if (candles.length < 10) return fallback;
  const step = (candles[candles.length - 1]![0] - candles[0]![0]) / (candles.length - 1) / 3600; // hours per candle
  const rets: number[] = [];
  for (let i = 1; i < candles.length; i++) rets.push(Math.log(candles[i]![1] / candles[i - 1]![1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1));
  const v = sd * Math.sqrt(4 / step);
  return Number.isFinite(v) ? Math.min(0.08, Math.max(0.008, v)) : fallback;
}
