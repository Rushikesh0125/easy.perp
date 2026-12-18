import { describe, expect, it } from "vitest";
import {
  type Candle,
  checkStake,
  feeOf,
  marketPrices,
  marketsAt,
  multipliers,
  outcomeOf,
  parseMarketId,
  settleStakes,
  USD,
} from "../src";

const T0 = Date.UTC(2026, 11, 18, 12, 0, 0);

describe("market schedule", () => {
  it("opens the next market and shows the running one", () => {
    const { open, running } = marketsAt("SOL", 5, T0 + 60_000);
    expect(running.startAt).toBe(T0);
    expect(open.startAt).toBe(T0 + 5 * 60_000);
    expect(open.lockAt).toBe(open.startAt - 10_000);
    expect(open.id).toBe(`SOL-5-${(T0 + 300_000) / 1000}`);
  });
  it("moves on to the market after next in the last seconds before a start", () => {
    const { open } = marketsAt("SOL", 5, T0 + 5 * 60_000 - 5_000);
    expect(open.startAt).toBe(T0 + 10 * 60_000);
  });
  it("parses only real market ids", () => {
    expect(parseMarketId(`BTC-60-${T0 / 1000}`)?.endAt).toBe(T0 + 3_600_000);
    expect(parseMarketId(`DOGE-5-${T0 / 1000}`)).toBeNull();
    expect(parseMarketId(`SOL-7-${T0 / 1000}`)).toBeNull();
    expect(parseMarketId(`SOL-60-${T0 / 1000 + 300}`)).toBeNull();
  });
});

describe("prices and outcome", () => {
  const m = { startAt: T0, endAt: T0 + 5 * 60_000 };
  const s = T0 / 1000;
  const candles: Candle[] = [0, 1, 2, 3, 4].map((i) => [s + i * 60, 100 + i, 99.5 + i]);
  it("takes the open at the start and the close at the end", () => {
    expect(marketPrices(candles, m)).toEqual({ start: 99.5, end: 104 });
  });
  it("needs both candles", () => {
    expect(marketPrices(candles.slice(1), m)).toBeNull();
    expect(marketPrices(candles.slice(0, 4), m)).toBeNull();
  });
  it("decides up, down, flat or void", () => {
    expect(outcomeOf({ start: 1, end: 2 }, 1, 1)).toBe("up");
    expect(outcomeOf({ start: 2, end: 1 }, 1, 1)).toBe("down");
    expect(outcomeOf({ start: 2, end: 2 }, 1, 1)).toBe("flat");
    expect(outcomeOf({ start: 1, end: 2 }, 1, 0)).toBe("void");
    expect(outcomeOf(null, 1, 1)).toBe("void");
  });
});

describe("payouts", () => {
  it("shares the pot minus 5% among winners, and adds up exactly", () => {
    const r = settleStakes(
      [
        { user: "a", side: "up", amount: 30 * USD },
        { user: "b", side: "up", amount: 10 * USD },
        { user: "c", side: "down", amount: 60 * USD },
      ],
      "up",
    );
    expect(r.fee).toBe(5 * USD);
    expect(r.payouts.map((p) => p.payout)).toEqual([71.25 * USD, 23.75 * USD, 0]);
    expect(r.payouts.reduce((a, p) => a + p.payout, 0) + r.fee).toBe(r.pot);
  });
  it("never takes more than the losing side, so winners get at least their stake", () => {
    expect(feeOf(1000 * USD, 10 * USD)).toBe(10 * USD);
    const r = settleStakes(
      [
        { user: "a", side: "up", amount: 1000 * USD },
        { user: "b", side: "down", amount: 10 * USD },
      ],
      "up",
    );
    expect(r.payouts[0]!.payout).toBe(1000 * USD);
  });
  it("puts rounding dust in the fee", () => {
    const r = settleStakes(
      [
        { user: "a", side: "up", amount: 1 },
        { user: "b", side: "up", amount: 1 },
        { user: "c", side: "up", amount: 1 },
        { user: "d", side: "down", amount: 7 * USD + 1 },
      ],
      "up",
    );
    expect(r.payouts.reduce((a, p) => a + p.payout, 0) + r.fee).toBe(r.pot);
    expect(r.fee).toBeGreaterThanOrEqual(feeOf(3, 7 * USD + 1));
  });
  it("refunds everyone in full on flat and void", () => {
    for (const o of ["flat", "void"] as const) {
      const r = settleStakes([{ user: "a", side: "up", amount: 5 * USD }], o);
      expect(r).toEqual({ fee: 0, pot: 5 * USD, payouts: [{ user: "a", side: "up", amount: 5 * USD, payout: 5 * USD }] });
    }
  });
  it("shows what $1 pays on each side", () => {
    expect(multipliers(40 * USD, 60 * USD)).toEqual({ up: 95 / 40, down: 95 / 60 });
    expect(multipliers(40 * USD, 0)).toEqual({ up: null, down: null });
  });
  it("checks stakes", () => {
    expect(checkStake(USD)).toEqual({ ok: true, amount: USD });
    expect(checkStake(USD / 2).ok).toBe(false);
    expect(checkStake(501 * USD).ok).toBe(false);
    expect(checkStake(1.5).ok).toBe(false);
  });
});
