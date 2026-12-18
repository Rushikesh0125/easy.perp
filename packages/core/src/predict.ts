/* Up/Down prediction markets (pot style, off chain for now). For each coin and length, markets run back to back:
   each starts when the one before it ends. You can join a market until LOCK_MS before it starts; at the
   end, if the price is above the start price Up wins, below it Down wins. The winning side shares the whole pot
   minus the app fee, in proportion to stakes. Nobody loses money to the fee alone: the fee never takes more than the
   losing side put in. Money is integer micro-dollars (1 = $0.000001) so sums are exact. Times are epoch ms. */
import type { Candle } from "./history";

export const PREDICT = {
  syms: ["SOL", "BTC", "ETH"] as const,
  /** Market lengths in minutes. */
  lengths: [5, 15, 60] as const,
  /** Entries close this long before the start, so a slow request can't see the start price. */
  lockMs: 10_000,
  /** Wait this long after the end before settling, so the last 1-minute candle is final. */
  settleDelayMs: 90_000,
  /** App fee: a share of the whole pot, capped at the losing side's total. */
  feeBps: 500,
  minStake: 1_000_000,
  maxStake: 500_000_000,
  /** Candle size used for the start and end prices (seconds). */
  granularity: 60,
} as const;

export type PredictSym = (typeof PREDICT.syms)[number];
export type PredictLen = (typeof PREDICT.lengths)[number];
export type Side = "up" | "down";
export const USD = 1_000_000;

const MIN = 60_000;

/** A market id: coin, length and start time, e.g. "SOL-5-1766059500". */
export function marketId(sym: string, len: number, startAt: number) {
  return `${sym}-${len}-${Math.round(startAt / 1000)}`;
}

export type MarketKey = { id: string; sym: PredictSym; len: PredictLen; startAt: number; endAt: number; lockAt: number };

function key(sym: PredictSym, len: PredictLen, startAt: number): MarketKey {
  return { id: marketId(sym, len, startAt), sym, len, startAt, endAt: startAt + len * MIN, lockAt: startAt - PREDICT.lockMs };
}

/** Parses a market id, or null if it isn't one of ours (unknown coin, unknown length, start not on a boundary). */
export function parseMarketId(id: string): MarketKey | null {
  const m = /^([A-Z]+)-(\d+)-(\d+)$/.exec(id);
  if (!m) return null;
  const sym = m[1] as PredictSym;
  const len = Number(m[2]) as PredictLen;
  const startAt = Number(m[3]) * 1000;
  if (!PREDICT.syms.includes(sym) || !PREDICT.lengths.includes(len) || startAt % (len * MIN) !== 0) return null;
  return key(sym, len, startAt);
}

/** The market you can join now (it starts at the next boundary) and the one that is running. */
export function marketsAt(sym: PredictSym, len: PredictLen, now: number) {
  const step = len * MIN;
  const runningStart = Math.floor(now / step) * step;
  let open = key(sym, len, runningStart + step);
  // In the last seconds before a start, the next one is already the one to join.
  if (now >= open.lockAt) open = key(sym, len, runningStart + 2 * step);
  return { open, running: key(sym, len, runningStart) };
}

/** Start and end prices from 1-minute candles: the open of the candle at the start, the close of the candle that
 *  ends at the end. Null when either candle is missing. */
export function marketPrices(candles: Candle[], m: { startAt: number; endAt: number }) {
  const g = PREDICT.granularity;
  const s = candles.find((c) => c[0] === m.startAt / 1000);
  const e = candles.find((c) => c[0] === m.endAt / 1000 - g);
  const start = s ? (s[2] ?? null) : null;
  const end = e ? e[1] : null;
  return start && end ? { start, end } : null;
}

export type Outcome = Side | "flat" | "void";

/** What happened: Up or Down won, the price didn't move (flat), or there's nothing to settle against (void: one side
 *  empty, or no price). Flat and void refund everyone in full. */
export function outcomeOf(prices: { start: number; end: number } | null, upTotal: number, downTotal: number): Outcome {
  if (!prices || upTotal <= 0 || downTotal <= 0) return "void";
  return prices.end > prices.start ? "up" : prices.end < prices.start ? "down" : "flat";
}

/** The app fee on a pot: feeBps of the whole pot, never more than the losing side's total. */
export function feeOf(win: number, lose: number) {
  return Math.min(Math.floor(((win + lose) * PREDICT.feeBps) / 10_000), lose);
}

export type Stake = { user: string; side: Side; amount: number };
export type Payout = { user: string; side: Side; amount: number; payout: number };

/** Pays out a market. Winners get stake × (pot − fee) ÷ winning total, rounded down; refunds pay stakes back.
 *  Rounding dust goes to the fee, so payouts + fee = pot exactly. */
export function settleStakes(stakes: Stake[], outcome: Outcome) {
  const up = stakes.filter((s) => s.side === "up").reduce((a, s) => a + s.amount, 0);
  const down = stakes.filter((s) => s.side === "down").reduce((a, s) => a + s.amount, 0);
  const pot = up + down;
  if (outcome === "flat" || outcome === "void")
    return { fee: 0, pot, payouts: stakes.map((s): Payout => ({ ...s, payout: s.amount })) };
  const win = outcome === "up" ? up : down;
  const share = pot - feeOf(win, pot - win);
  const payouts = stakes.map((s): Payout => ({ ...s, payout: s.side === outcome ? Math.floor((s.amount * share) / win) : 0 }));
  const paid = payouts.reduce((a, p) => a + p.payout, 0);
  return { fee: pot - paid, pot, payouts };
}

/** What $1 on each side would pay back now (before more people join), or null for a side nobody is on yet. */
export function multipliers(upTotal: number, downTotal: number) {
  const m = (win: number, lose: number) => (win > 0 && lose > 0 ? (win + lose - feeOf(win, lose)) / win : null);
  return { up: m(upTotal, downTotal), down: m(downTotal, upTotal) };
}

/** Checks a stake in micro-dollars. */
export function checkStake(amount: unknown): { ok: true; amount: number } | { ok: false; error: string } {
  const a = Number(amount);
  if (!Number.isInteger(a)) return { ok: false, error: "enter an amount" };
  if (a < PREDICT.minStake) return { ok: false, error: `the smallest entry is $${PREDICT.minStake / USD}` };
  if (a > PREDICT.maxStake) return { ok: false, error: `the largest entry is $${PREDICT.maxStake / USD}` };
  return { ok: true, amount: a };
}
