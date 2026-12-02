/* Daily Chart: once a UTC day everyone draws SOL's next 4 hours (12:00 → 16:00 UTC) relative to the 12:00 price.
   Drawings can change until 12:00; after 16:00 each is scored by how close it stayed to the real 15-minute closes.
   Free to play, no stake. Times are epoch ms; a drawing is [{t: hours after lock, r: price ÷ lock price}]. */
import type { Candle } from "./history";

export const DAILY = {
  sym: "SOL",
  lockHourUtc: 12,
  hours: 4,
  /** Candle size used for scoring (seconds). */
  granularity: 900,
  /** Drawing limits: ± this far from the lock price. */
  maxMove: 0.15,
  /** Scoring scale: an average miss of this much (as a fraction of price) scores 50. */
  halfScoreErr: 0.005,
  /** Wait this long after the end before settling, so the last candle is final. */
  settleDelayMs: 5 * 60_000,
};

export type DailyShape = { t: number; r: number }[];
const H = 3_600_000;
const DAY = 24 * H;

const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Lock and end times for a contest day ("YYYY-MM-DD"). */
export function dailyTimes(day: string) {
  const lockAt = Date.parse(`${day}T00:00:00Z`) + DAILY.lockHourUtc * H;
  return { day, lockAt, endAt: lockAt + DAILY.hours * H };
}

/** The contest you can still draw for (today's until it locks, then tomorrow's). */
export function entryDay(now = Date.now()) {
  const today = dailyTimes(dayKey(now));
  return now < today.lockAt ? today : dailyTimes(dayKey(now + DAY));
}

/** The most recent contest that has locked (today's after 12:00 UTC, otherwise yesterday's), and its phase. */
export function latestDay(now = Date.now()) {
  const today = dailyTimes(dayKey(now));
  const d = now >= today.lockAt ? today : dailyTimes(dayKey(now - DAY));
  const phase: "live" | "scoring" | "settled-ready" =
    now < d.endAt ? "live" : now < d.endAt + DAILY.settleDelayMs ? "scoring" : "settled-ready";
  return { ...d, phase };
}

export type DailyCheck = { ok: true; shape: DailyShape } | { ok: false; error: string };

/** A valid drawing: starts at {0, 1}, moves forward in time, ends between 3.5h and 4h, stays within ±15%. */
export function checkDailyShape(raw: unknown): DailyCheck {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 80) return { ok: false, error: "draw 2 to 80 points" };
  const shape: DailyShape = [];
  for (const q of raw) {
    const t = Number((q as { t?: unknown })?.t);
    const r = Number((q as { r?: unknown })?.r);
    if (!Number.isFinite(t) || !Number.isFinite(r)) return { ok: false, error: "points need numeric t and r" };
    if (Math.abs(r - 1) > DAILY.maxMove) return { ok: false, error: "the drawing goes too far from the price" };
    const prev = shape[shape.length - 1];
    if (prev ? t <= prev.t : Math.abs(t) > 1e-6) return { ok: false, error: "start at 12:00 and move forward in time" };
    shape.push({ t: Math.round(t * 1e4) / 1e4, r: Math.round(r * 1e6) / 1e6 });
  }
  shape[0] = { t: 0, r: 1 };
  const end = shape[shape.length - 1]!.t;
  if (end < DAILY.hours - 0.5 || end > DAILY.hours) return { ok: false, error: "draw all the way to 16:00" };
  return { ok: true, shape };
}

/** The real path relative to the lock price, from candles: {0, 1} at the lock, then each 15-minute close.
 *  Null if the lock candle isn't there yet. */
export function actualFromCandles(candles: Candle[], lockAt: number, upTo = Number.POSITIVE_INFINITY): DailyShape | null {
  const lockSec = lockAt / 1000;
  const g = DAILY.granularity;
  const first = candles.find((c) => c[0] === lockSec);
  const lockPrice = first?.[2] ?? first?.[1];
  if (!lockPrice) return null;
  const out: DailyShape = [{ t: 0, r: 1 }];
  for (const c of candles) {
    if (c[0] < lockSec) continue;
    const t = (c[0] + g - lockSec) / 3600; // a candle's close is the price at its end
    if (t > DAILY.hours + 1e-9 || (c[0] + g) * 1000 > upTo) break;
    out.push({ t: Math.round(t * 1e4) / 1e4, r: c[1] / lockPrice });
  }
  return out;
}

/** Lock price for a contest from candles (open of the lock candle). */
export function lockPriceFrom(candles: Candle[], lockAt: number) {
  const c = candles.find((x) => x[0] === lockAt / 1000);
  return c ? (c[2] ?? c[1]) : null;
}

function at(shape: DailyShape, t: number) {
  if (t <= shape[0]!.t) return shape[0]!.r;
  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1]!,
      b = shape[i]!;
    if (t <= b.t) return a.r + ((b.r - a.r) * (t - a.t)) / (b.t - a.t || 1);
  }
  return shape[shape.length - 1]!.r;
}

/** Score a drawing against the real path so far: mean absolute miss (fraction of price) over the real points after
 *  the lock, and an accuracy from 0 to 100 (50 at DAILY.halfScoreErr). */
export function scoreDaily(shape: DailyShape, actual: DailyShape) {
  const pts = actual.filter((q) => q.t > 0);
  if (!pts.length) return { err: 0, accuracy: 100, points: 0 };
  const err = pts.reduce((a, q) => a + Math.abs(at(shape, q.t) - q.r), 0) / pts.length;
  return { err, accuracy: Math.round(1000 / (1 + err / DAILY.halfScoreErr)) / 10, points: pts.length };
}

/** Ranks entries by miss (smallest first); ties share a rank. */
export function rankDaily<T extends { err: number }>(entries: T[]): (T & { rank: number })[] {
  const sorted = [...entries].sort((a, b) => a.err - b.err);
  let rank = 0;
  return sorted.map((e, i) => {
    if (i === 0 || e.err > sorted[i - 1]!.err + 1e-12) rank = i + 1;
    return { ...e, rank };
  });
}
