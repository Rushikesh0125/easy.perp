import { describe, expect, it } from "vitest";
import {
  actualFromCandles,
  checkDailyShape,
  DAILY,
  dailyTimes,
  entryDay,
  latestDay,
  lockPriceFrom,
  rankDaily,
  scoreDaily,
} from "../src/daily";
import type { Candle } from "../src/history";

const D = "2026-12-02";
const lock = Date.parse(`${D}T12:00:00Z`);

describe("daily schedule", () => {
  it("draws for today until 12:00 UTC, then for tomorrow", () => {
    expect(entryDay(Date.parse(`${D}T11:59:00Z`)).day).toBe(D);
    expect(entryDay(Date.parse(`${D}T12:00:00Z`)).day).toBe("2026-12-03");
  });
  it("latest contest and its phase", () => {
    expect(latestDay(Date.parse(`${D}T09:00:00Z`))).toMatchObject({ day: "2026-12-01", phase: "settled-ready" });
    expect(latestDay(Date.parse(`${D}T13:00:00Z`))).toMatchObject({ day: D, phase: "live" });
    expect(latestDay(Date.parse(`${D}T16:02:00Z`))).toMatchObject({ day: D, phase: "scoring" });
    expect(latestDay(Date.parse(`${D}T16:06:00Z`))).toMatchObject({ day: D, phase: "settled-ready" });
    expect(dailyTimes(D)).toEqual({ day: D, lockAt: lock, endAt: lock + 4 * 3_600_000 });
  });
});

describe("daily drawings", () => {
  const good = [
    { t: 0, r: 1 },
    { t: 2, r: 0.99 },
    { t: 4, r: 1.02 },
  ];
  it("accepts a full drawing", () => expect(checkDailyShape(good).ok).toBe(true));
  it.each([
    [
      "short",
      [
        { t: 0, r: 1 },
        { t: 2, r: 1.01 },
      ],
      /16:00/,
    ],
    [
      "too long",
      [
        { t: 0, r: 1 },
        { t: 5, r: 1.01 },
      ],
      /16:00/,
    ],
    [
      "too far",
      [
        { t: 0, r: 1 },
        { t: 4, r: 1.3 },
      ],
      /too far/,
    ],
    [
      "backwards",
      [
        { t: 0, r: 1 },
        { t: 3, r: 1 },
        { t: 2, r: 1 },
        { t: 4, r: 1 },
      ],
      /forward/,
    ],
    ["not a list", "x", /2 to 80/],
  ])("refuses %s", (_n, raw, err) => {
    const c = checkDailyShape(raw);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.error).toMatch(err as RegExp);
  });
});

/** 15-minute candles from the lock: open of the first is 100, closes follow `rs`. */
const candles = (rs: number[]): Candle[] => [
  [lock / 1000 - 900, 99.5, 99, 100, 99],
  ...rs.map((r, i): Candle => [lock / 1000 + i * 900, 100 * r, i === 0 ? 100 : 100 * rs[i - 1]!]),
];

describe("daily scoring", () => {
  const rs = Array.from({ length: 16 }, (_x, i) => 1 + (0.02 * (i + 1)) / 16); // steady +2%
  it("builds the real path from candle closes", () => {
    const a = actualFromCandles(candles(rs), lock)!;
    expect(a).toHaveLength(17);
    expect(a[0]).toEqual({ t: 0, r: 1 });
    expect(a[16]!.t).toBe(4);
    expect(a[16]!.r).toBeCloseTo(1.02);
    expect(lockPriceFrom(candles(rs), lock)).toBe(100);
    expect(actualFromCandles(candles(rs), lock, lock + 3600_000)).toHaveLength(5); // only closes up to 13:00
    expect(actualFromCandles([], lock)).toBeNull();
  });
  it("a perfect drawing scores 100; a miss of halfScoreErr scores 50", () => {
    const a = actualFromCandles(candles(rs), lock)!;
    expect(scoreDaily(a, a)).toMatchObject({ err: 0, accuracy: 100, points: 16 });
    const off = a.map((q) => ({ t: q.t, r: q.r + DAILY.halfScoreErr }));
    expect(scoreDaily(off, a).accuracy).toBe(50);
  });
  it("closer drawings rank higher; ties share a rank", () => {
    const a = actualFromCandles(candles(rs), lock)!;
    const flat = [
      { t: 0, r: 1 },
      { t: 4, r: 1 },
    ];
    const right = [
      { t: 0, r: 1 },
      { t: 4, r: 1.02 },
    ];
    const wrong = [
      { t: 0, r: 1 },
      { t: 4, r: 0.98 },
    ];
    const ranked = rankDaily([
      { who: "flat", ...scoreDaily(flat, a) },
      { who: "wrong", ...scoreDaily(wrong, a) },
      { who: "right", ...scoreDaily(right, a) },
      { who: "right2", ...scoreDaily(right, a) },
    ]);
    expect(ranked.map((r) => [r.who, r.rank])).toEqual([
      ["right", 1],
      ["right2", 1],
      ["flat", 3],
      ["wrong", 4],
    ]);
  });
});
