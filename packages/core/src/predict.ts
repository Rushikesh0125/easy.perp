/* Draw-the-line prediction markets (pot style, off chain for now), from the investor deck: draw the price path for
   the next 1 or 4 hours. When the market ends every drawing is scored on how close it stayed to the real price; the
   drawings better than the median accuracy share the losers' stakes, less the app fee. The fee never takes more than
   the losers put in, so a winner always gets at least their stake back. Money is integer micro-dollars
   (1 = $0.000001); times are epoch ms. */
import type { Candle } from "./history";

export const PREDICT = {
  syms: ["SOL", "BTC", "ETH"] as const,
  /** Market lengths, minutes. */
  lineLengths: [60, 240] as const,
  /** Entries close this long before the start, so a slow request can't see the start price. */
  lockMs: 5_000,
  /** Wait this long after the end before settling, so the last candle is final. */
  settleDelayMs: 90_000,
  /** App fee: a share of the whole pot, capped at what the losers put in. */
  feeBps: 500,
  minStake: 1_000_000,
  maxStake: 500_000_000,
  /** A market needs this many players, or everyone is refunded. */
  minLinePlayers: 3,
} as const;

export type PredictSym = (typeof PREDICT.syms)[number];
export const USD = 1_000_000;
const MIN = 60_000;

/* ---------- ids and schedule ---------- */

export type MarketKey = {
  id: string;
  sym: PredictSym;
  len: number;
  /** When entries open (the previous market's start). */
  openAt: number;
  startAt: number;
  endAt: number;
  lockAt: number;
};

/** A market id, e.g. "L-BTC-60-1766059200". */
export function marketId(sym: string, len: number, startAt: number) {
  return `L-${sym}-${len}-${Math.round(startAt / 1000)}`;
}

function key(sym: PredictSym, len: number, startAt: number): MarketKey {
  const step = len * MIN;
  return {
    id: marketId(sym, len, startAt),
    sym,
    len,
    openAt: startAt - step,
    startAt,
    endAt: startAt + step,
    lockAt: startAt - PREDICT.lockMs,
  };
}

/** Parses a market id, or null if it isn't one of ours. */
export function parseMarketId(id: string): MarketKey | null {
  const m = /^L-([A-Z]+)-(\d+)-(\d+)$/.exec(id);
  if (!m) return null;
  const sym = m[1] as PredictSym;
  const len = Number(m[2]);
  const startAt = Number(m[3]) * 1000;
  if (!PREDICT.syms.includes(sym) || !(PREDICT.lineLengths as readonly number[]).includes(len) || startAt % (len * MIN) !== 0)
    return null;
  return key(sym, len, startAt);
}

/** The market you can join now (it starts at the next boundary) and the one that is running. */
export function marketsAt(sym: PredictSym, len: number, now: number) {
  const step = len * MIN;
  const runningStart = Math.floor(now / step) * step;
  let open = key(sym, len, runningStart + step);
  // In the last seconds before a start, the next one is already the one to join.
  if (now >= open.lockAt) open = key(sym, len, runningStart + 2 * step);
  return { open, running: key(sym, len, runningStart) };
}

/** Bar size (seconds) a market is read in: 1-minute bars, 5-minute bars for the 4-hour market. */
export function barSec(len: number) {
  return len >= 240 ? 300 : 60;
}

/* ---------- money ---------- */

/** The app fee on a pot: feeBps of the whole pot, never more than what the losers put in. */
export function feeOf(pot: number, losers: number) {
  return Math.min(Math.floor((pot * PREDICT.feeBps) / 10_000), losers);
}

/** Checks a stake in micro-dollars. */
export function checkStake(amount: unknown): { ok: true; amount: number } | { ok: false; error: string } {
  const a = Number(amount);
  if (!Number.isInteger(a)) return { ok: false, error: "enter an amount" };
  if (a < PREDICT.minStake) return { ok: false, error: `the smallest entry is $${PREDICT.minStake / USD}` };
  if (a > PREDICT.maxStake) return { ok: false, error: `the largest entry is $${PREDICT.maxStake / USD}` };
  return { ok: true, amount: a };
}

/* ---------- line markets ---------- */

/** A drawing: t = minutes after the start, r = price ÷ start price. Starts at {0, 1}. */
export type LineShape = { t: number; r: number }[];

/** How far a drawing may go from the start price, and the miss that scores 50 accuracy, by length. */
export function lineScale(len: number) {
  return len >= 240 ? { maxMove: 0.15, halfErr: 0.005 } : { maxMove: 0.06, halfErr: 0.0025 };
}

/** A valid drawing: starts at {0, 1}, moves forward, reaches the last eighth of the window, stays in range. */
export function checkLineShape(raw: unknown, len: number): { ok: true; shape: LineShape } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 120) return { ok: false, error: "draw 2 to 120 points" };
  const { maxMove } = lineScale(len);
  const shape: LineShape = [];
  for (const q of raw) {
    const t = Number((q as { t?: unknown })?.t);
    const r = Number((q as { r?: unknown })?.r);
    if (!Number.isFinite(t) || !Number.isFinite(r)) return { ok: false, error: "points need numeric t and r" };
    if (Math.abs(r - 1) > maxMove) return { ok: false, error: "the drawing goes too far from the price" };
    const prev = shape[shape.length - 1];
    if (prev ? t <= prev.t : Math.abs(t) > 1e-6) return { ok: false, error: "start at the start and move forward in time" };
    if (t > len + 1e-6) return { ok: false, error: "the drawing runs past the end" };
    shape.push({ t: Math.round(t * 100) / 100, r: Math.round(r * 1e6) / 1e6 });
  }
  shape[0] = { t: 0, r: 1 };
  if (shape[shape.length - 1]!.t < len * 0.875) return { ok: false, error: "draw all the way to the end" };
  return { ok: true, shape };
}

/** The real path relative to the start price, from candles: {0, 1}, then each bar's close. Null without the start
 *  bar. `upTo` cuts it at a time (a market still playing out). */
export function linePath(candles: Candle[], m: { startAt: number; endAt: number }, g: number, upTo = Number.POSITIVE_INFINITY) {
  const s = m.startAt / 1000;
  const first = candles.find((c) => c[0] === s);
  const start = first?.[2] ?? first?.[1];
  if (!start) return null;
  const path: LineShape = [{ t: 0, r: 1 }];
  for (const c of [...candles].sort((a, b) => a[0] - b[0])) {
    if (c[0] < s) continue;
    const endSec = c[0] + g;
    if (endSec * 1000 > m.endAt || endSec * 1000 > upTo) break;
    path.push({ t: Math.round(((endSec - s) / 60) * 100) / 100, r: c[1] / start });
  }
  return { start, path };
}

function at(shape: LineShape, t: number) {
  if (t <= shape[0]!.t) return shape[0]!.r;
  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1]!,
      b = shape[i]!;
    if (t <= b.t) return a.r + ((b.r - a.r) * (t - a.t)) / (b.t - a.t || 1);
  }
  return shape[shape.length - 1]!.r;
}

/** Mean miss (fraction of price) over the real points after the start, and accuracy 0–100 (50 at halfErr). */
export function scoreLine(shape: LineShape, actual: LineShape, len: number) {
  const pts = actual.filter((q) => q.t > 0);
  if (!pts.length) return { err: 0, accuracy: 100, points: 0 };
  const err = pts.reduce((a, q) => a + Math.abs(at(shape, q.t) - q.r), 0) / pts.length;
  return { err, accuracy: Math.round(1000 / (1 + err / lineScale(len).halfErr)) / 10, points: pts.length };
}

export type LineStake = { user: string; amount: number; accuracy: number };

/** The median of the players' accuracies. */
export function medianOf(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length / 2;
  return s.length % 2 ? s[Math.floor(mid)]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Pays out a line market. Below the median accuracy loses the stake; exactly on it gets the stake back; above it gets
 *  the stake back plus a share of what the losers put in, less the fee, weighted by stake × (accuracy − median)².
 *  Fewer than minLinePlayers, no price (accuracy NaN), or nobody above the median: everyone is refunded. */
export function settleLine(stakes: LineStake[]) {
  const pot = stakes.reduce((a, s) => a + s.amount, 0);
  const refund = (median: number | null) => ({ fee: 0, pot, median, payouts: stakes.map((s) => ({ ...s, payout: s.amount })) });
  if (stakes.length < PREDICT.minLinePlayers || stakes.some((s) => !Number.isFinite(s.accuracy))) return refund(null);
  const median = medianOf(stakes.map((s) => s.accuracy));
  const losers = stakes.filter((s) => s.accuracy < median).reduce((a, s) => a + s.amount, 0);
  const weight = (s: LineStake) => (s.accuracy > median ? s.amount * (s.accuracy - median) ** 2 : 0);
  const total = stakes.reduce((a, s) => a + weight(s), 0);
  if (losers <= 0 || total <= 0) return refund(median);
  const share = losers - feeOf(pot, losers);
  const payouts = stakes.map((s) => ({
    ...s,
    payout: s.accuracy < median ? 0 : s.accuracy === median ? s.amount : s.amount + Math.floor((share * weight(s)) / total),
  }));
  return { fee: pot - payouts.reduce((a, p) => a + p.payout, 0), pot, median, payouts };
}
