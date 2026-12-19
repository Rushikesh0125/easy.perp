import { describe, expect, it } from "vitest";
import {
  barSec,
  type Candle,
  checkLineShape,
  checkStake,
  feeOf,
  linePath,
  marketsAt,
  parseMarketId,
  scoreLine,
  settleLine,
  USD,
} from "../src";

const T0 = Date.UTC(2026, 11, 18, 12, 0, 0);
const S = T0 / 1000;

describe("schedule and ids", () => {
  it("opens the next market and shows the running one", () => {
    const { open, running } = marketsAt("SOL", 60, T0 + 60_000);
    expect(running.startAt).toBe(T0);
    expect(open).toMatchObject({ startAt: T0 + 3_600_000, openAt: T0, lockAt: T0 + 3_595_000, id: `L-SOL-60-${S + 3600}` });
  });
  it("moves on in the last seconds before a start", () => {
    expect(marketsAt("SOL", 60, T0 + 3_597_000).open.startAt).toBe(T0 + 2 * 3_600_000);
  });
  it("parses only real ids", () => {
    expect(parseMarketId(`L-BTC-240-${S}`)).toMatchObject({ len: 240, endAt: T0 + 4 * 3_600_000 });
    expect(parseMarketId(`L-SOL-60-${S + 300}`)).toBeNull(); // not on an hour
    expect(parseMarketId(`L-SOL-5-${S}`)).toBeNull(); // not a market length
    expect(parseMarketId(`L-DOGE-60-${S}`)).toBeNull();
    expect(parseMarketId(`C-SOL-5-bb-${S}`)).toBeNull();
  });
  it("reads the 4-hour market in 5-minute bars", () => {
    expect([barSec(60), barSec(240)]).toEqual([60, 300]);
  });
});

describe("money", () => {
  it("never takes more than the losers put in", () => {
    expect(feeOf(100 * USD, 50 * USD)).toBe(5 * USD);
    expect(feeOf(100 * USD, 2 * USD)).toBe(2 * USD);
  });
  it("checks stakes", () => {
    expect(checkStake(USD).ok).toBe(true);
    expect(checkStake(USD / 2).ok).toBe(false);
    expect(checkStake(501 * USD).ok).toBe(false);
  });
});

describe("line markets", () => {
  const m = { startAt: T0, endAt: T0 + 3_600_000 };
  it("checks drawings", () => {
    expect(
      checkLineShape(
        [
          { t: 0, r: 1 },
          { t: 60, r: 1.01 },
        ],
        60,
      ).ok,
    ).toBe(true);
    expect(
      checkLineShape(
        [
          { t: 0, r: 1 },
          { t: 30, r: 1.01 },
        ],
        60,
      ).ok,
    ).toBe(false); // stops halfway
    expect(
      checkLineShape(
        [
          { t: 0, r: 1 },
          { t: 60, r: 1.2 },
        ],
        60,
      ).ok,
    ).toBe(false); // too far for 1 hour
    expect(
      checkLineShape(
        [
          { t: 0, r: 1 },
          { t: 240, r: 1.1 },
        ],
        240,
      ).ok,
    ).toBe(true);
  });
  it("builds the real path from bar closes, cut at a time", () => {
    const candles: Candle[] = Array.from({ length: 60 }, (_, i) => [S + i * 60, 100 + i / 10, 100]);
    const full = linePath(candles, m, 60)!;
    expect(full.start).toBe(100);
    expect(full.path).toHaveLength(61);
    expect(full.path[60]!.t).toBe(60);
    expect(full.path[60]!.r).toBeCloseTo(1.059, 9);
    expect(linePath(candles, m, 60, T0 + 10 * 60_000)!.path).toHaveLength(11);
    expect(linePath(candles.slice(1), m, 60)).toBeNull();
  });
  it("scores closeness", () => {
    const actual = [
      { t: 0, r: 1 },
      { t: 30, r: 1.005 },
      { t: 60, r: 1.01 },
    ];
    expect(scoreLine(actual, actual, 60).accuracy).toBe(100);
    expect(
      scoreLine(
        [
          { t: 0, r: 1 },
          { t: 60, r: 1 },
        ],
        actual,
        60,
      ).accuracy,
    ).toBeCloseTo(25, 0);
  });
  it("matches the deck's six $1 players: below the median lose, above split the rest by skill", () => {
    const accs = [91, 84, 76, 63, 51, 38];
    const r = settleLine(accs.map((a, i) => ({ user: `p${i}`, amount: USD, accuracy: a })));
    expect(r.median).toBe(69.5);
    const pay = r.payouts.map((p) => p.payout);
    expect(pay.slice(3)).toEqual([0, 0, 0]);
    expect(pay[0]! > pay[1]! && pay[1]! > pay[2]! && pay[2]! > USD).toBe(true);
    expect(r.fee - feeOf(6 * USD, 3 * USD)).toBeGreaterThanOrEqual(0); // plus rounding dust
    expect(r.fee - feeOf(6 * USD, 3 * USD)).toBeLessThan(3);
    expect(pay.reduce((a, b) => a + b, 0) + r.fee).toBe(r.pot);
  });
  it("gives the median player their stake back", () => {
    const r = settleLine([90, 70, 50].map((a, i) => ({ user: `p${i}`, amount: 2 * USD, accuracy: a })));
    expect(r.payouts.map((p) => p.payout)).toEqual([4 * USD - feeOf(6 * USD, 2 * USD), 2 * USD, 0]);
  });
  it("refunds with too few players, no price, or everyone tied", () => {
    expect(
      settleLine([
        { user: "a", amount: USD, accuracy: 90 },
        { user: "b", amount: USD, accuracy: 10 },
      ]).fee,
    ).toBe(0);
    const tie = settleLine([1, 2, 3].map((i) => ({ user: `p${i}`, amount: USD, accuracy: 50 })));
    expect(tie.payouts.every((p) => p.payout === USD)).toBe(true);
    const noPrice = settleLine([1, 2, 3].map((i) => ({ user: `p${i}`, amount: USD, accuracy: Number.NaN })));
    expect(noPrice.payouts.every((p) => p.payout === USD)).toBe(true);
  });
});
