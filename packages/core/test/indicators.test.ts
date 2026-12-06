import { describe, expect, it } from "vitest";
import {
  type Bar,
  barsFrom,
  bollinger,
  type Candle,
  combineVerdict,
  computeIndicator,
  ema,
  IND_KINDS,
  judgeTrade,
  macd,
  projectIndicator,
  readIndicator,
  regimeOf,
  rsi,
  withLivePrice,
} from "../src";

const H = 3600;
/** Bars from a close series (open = previous close, small wicks). */
const barsOf = (cs: number[], sec = H): Bar[] =>
  cs.map((c, i) => {
    const o = i ? cs[i - 1]! : c;
    return { t: 1_700_000_000 - (1_700_000_000 % sec) + i * sec, o, h: Math.max(o, c) * 1.001, l: Math.min(o, c) * 0.999, c };
  });
const trendUp = (n = 200) => Array.from({ length: n }, (_x, i) => 100 + i * 0.4 + Math.sin(i / 2) * 0.6);
const trendDown = (n = 200) => Array.from({ length: n }, (_x, i) => 200 - i * 0.4 + Math.sin(i / 2) * 0.6);
const sideways = (n = 200) => Array.from({ length: n }, (_x, i) => 100 + Math.sin(i / 3) * 3);

describe("indicator math", () => {
  it("EMA seeds with the SMA and follows the series", () => {
    const e = ema([1, 2, 3, 4, 5, 6], 3);
    expect(e.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(e[2]).toBe(2);
    expect(e[3]).toBe(3);
    expect(e[5]).toBe(5);
  });
  it("RSI is 100 when price only rises and ~50 when it alternates", () => {
    expect(
      rsi(
        Array.from({ length: 30 }, (_x, i) => i),
        14,
      ).at(-1),
    ).toBe(100);
    const alt = rsi(
      Array.from({ length: 60 }, (_x, i) => 100 + (i % 2)),
      14,
    ).at(-1)!;
    expect(alt).toBeGreaterThan(40);
    expect(alt).toBeLessThan(60);
  });
  it("Bollinger bands are symmetric around the 20 SMA", () => {
    const b = bollinger(sideways(60));
    const i = 59;
    expect(b.upper[i]! - b.mid[i]!).toBeCloseTo(b.mid[i]! - b.lower[i]!, 9);
  });
  it("MACD histogram is line minus signal", () => {
    const m = macd(trendUp(80));
    expect(m.hist[79]).toBeCloseTo(m.line[79]! - m.signal[79]!, 12);
    expect(m.line[79]).toBeGreaterThan(0);
  });
});

describe("regime", () => {
  it("tells trends from ranges", () => {
    expect(regimeOf(trendUp()).regime).toBe("up");
    expect(regimeOf(trendDown()).regime).toBe("down");
    expect(regimeOf(sideways()).regime).toBe("range");
  });
});

describe("candles", () => {
  it("group 1h candles into 4h bars aligned to the epoch", () => {
    const t0 = 4 * H * 1000;
    const cs: Candle[] = Array.from({ length: 8 }, (_x, i) => [t0 + i * H, 10 + i, 9 + i, 11 + i, 8 + i]);
    const b = barsFrom(cs, 4 * H);
    expect(b).toHaveLength(2);
    expect(b[0]).toEqual({ t: t0, o: 9, h: 14, l: 8, c: 13 });
  });
  it("close the last bar at the live price", () => {
    const b = withLivePrice(barsOf([1, 2, 3]), 5);
    expect(b.at(-1)!.c).toBe(5);
    expect(b.at(-1)!.h).toBe(5);
  });
});

describe("applied correctly", () => {
  it("RSI zones shift with the trend (40/80 up, 20/60 down, 30/70 sideways)", () => {
    expect(computeIndicator("rsi", barsOf(trendUp()), 1)!.facts).toMatchObject({ zone_lower: 40, zone_upper: 80 });
    expect(computeIndicator("rsi", barsOf(trendDown()), 1)!.facts).toMatchObject({ zone_lower: 20, zone_upper: 60 });
    expect(computeIndicator("rsi", barsOf(sideways()), 1)!.facts).toMatchObject({ zone_lower: 30, zone_upper: 70 });
  });
  it("EMA settings follow the candle size", () => {
    expect(computeIndicator("ema", barsOf(trendUp(300)), 0.25)!.label).toBe("EMA 20 / 50");
    expect(computeIndicator("ema", barsOf(trendUp(300), 86400), 24)!.label).toBe("EMA 50 / 200");
  });
  it("needs enough history", () => {
    expect(computeIndicator("rsi", barsOf(trendUp(30)), 1)).toBeNull();
  });
  it("in an uptrend, high RSI is not read as a sell, and a short is called out", () => {
    const x = computeIndicator("rsi", barsOf(trendUp()), 1)!;
    expect(readIndicator(x).mistake).toMatch(/Selling just because RSI is above 70/);
    expect(judgeTrade(x, -1, 8).stance).toBe("disagrees");
  });
  it("EMA crosses get low weight in a sideways market", () => {
    const x = computeIndicator("ema", barsOf(sideways()), 1)!;
    expect(readIndicator(x).weight).toBe("low");
    expect(judgeTrade(x, 1, 8).stance).toBe("mixed");
  });
  it("EMA agrees with a long in an uptrend and not with a short", () => {
    const x = computeIndicator("ema", barsOf(trendUp()), 1)!;
    expect(judgeTrade(x, 1, 8).stance).toBe("agrees");
    expect(judgeTrade(x, -1, 8).stance).toBe("disagrees");
  });
  it("a trade shorter than two candles gets minimal weight", () => {
    const x = computeIndicator("ema", barsOf(trendUp()), 4)!;
    expect(judgeTrade(x, 1, 1).strength).toBe(1);
  });
  it("every kind returns drawable series, facts and a reading", () => {
    for (const k of IND_KINDS)
      for (const cs of [trendUp(), trendDown(), sideways()]) {
        const x = computeIndicator(k, barsOf(cs), 1)!;
        expect(x.lines.length).toBeGreaterThan(0);
        expect(x.lines.every((l) => l.pts.length > 50 && l.pts.every((p) => Number.isFinite(p.v)))).toBe(true);
        const rd = readIndicator(x);
        expect(rd.headline.length).toBeGreaterThan(3);
        expect(rd.read).not.toMatch(/NaN|undefined/);
        expect(judgeTrade(x, 1, 8).line).not.toMatch(/NaN|undefined/);
        expect(x.marks.length).toBeLessThanOrEqual(6);
      }
  });
});

describe("visual card text", () => {
  it("every reading has a short don't / do pair", () => {
    for (const k of IND_KINDS)
      for (const cs of [trendUp(), trendDown(), sideways()]) {
        const rd = readIndicator(computeIndicator(k, barsOf(cs), 1)!);
        expect(rd.dont.length).toBeLessThanOrEqual(45);
        expect(rd.do.length).toBeLessThanOrEqual(45);
      }
  });
});

describe("drawn line through the indicator", () => {
  const t0 = 1_699_999_200; // on the hour, like exchange candles
  const nowSec = t0 + 199 * 3600 + 1800; // half way through the last 1h candle
  const cs = trendUp();
  const times = cs.map((_c, i) => t0 + i * 3600);
  const P = cs.at(-1)!;
  const line = (end: number, dip = 0) => [
    { t: 0, p: P },
    { t: 3, p: P * (1 - dip) },
    { t: 8, p: P * (1 + end) },
  ];

  it("joins the real series and covers one point per candle to the line's end", () => {
    const pr = projectIndicator("rsi", cs, times, 1, line(0.02), nowSec)!;
    expect(pr.pane).toBe("sub");
    const pts = pr.lines[0]!.pts;
    expect(pts[0]!.t).toBeLessThan(0);
    expect(pr.candles).toBe(9);
    expect(pts.every((p) => Number.isFinite(p.v))).toBe(true);
  });
  it("flags a line that stretches RSI past its zone", () => {
    const pr = projectIndicator("rsi", cs, times, 1, line(0.15), nowSec)!;
    expect(pr.checks[0]).toMatchObject({ tone: "r" });
    expect(pr.checks[0]!.at!.t).toBeGreaterThan(0);
  });
  it("flags a dip through the slow EMA in an uptrend", () => {
    const pr = projectIndicator("ema", cs, times, 1, line(0.02, 0.12), nowSec)!;
    expect(pr.checks.some((c) => c.label === "Through EMA 50" && c.tone === "r")).toBe(true);
  });
  it("flags a target beyond the projected band", () => {
    const pr = projectIndicator("bb", cs, times, 1, line(0.2), nowSec)!;
    expect(pr.checks[0]!.label).toBe("Beyond band");
  });
  it("says when the line is too short for the candle size", () => {
    const pr = projectIndicator(
      "macd",
      cs,
      times,
      4,
      [
        { t: 0, p: P },
        { t: 1, p: P * 1.01 },
      ],
      nowSec,
    )!;
    expect(pr.checks.some((c) => c.label === "Too short")).toBe(true);
  });
});

describe("verdict with the drawn line", () => {
  const v = { stance: "agrees" as const, strength: 4 as const, label: "RSI agrees", line: "With the trend." };
  const r = { tone: "r" as const, label: "RSI 84 here", text: "Your line takes RSI to 84." };
  const g = { tone: "g" as const, label: "Inside bands", text: "Target stays inside." };
  it("a problem on the line pulls an agreeing setup down to mixed", () => {
    const c = combineVerdict("rsi", v, [r]);
    expect(c.stance).toBe("mixed");
    expect(c.label).toBe("RSI is mixed");
    expect(c.line).toContain("Along your line: your line takes RSI to 84.");
  });
  it("two problems turn it against the trade", () => {
    expect(combineVerdict("rsi", v, [r, { ...r, label: "x" }]).stance).toBe("disagrees");
  });
  it("support on the line lifts a mixed setup", () => {
    const m = { ...v, stance: "mixed" as const, strength: 2 as const };
    expect(combineVerdict("bb", m, [g, { ...g, label: "y" }]).stance).toBe("agrees");
  });
  it("neutral checks change nothing, and short trades keep minimal weight", () => {
    expect(combineVerdict("macd", v, [{ tone: "n", label: "Too short", text: "Short." }])).toEqual(v);
    expect(combineVerdict("ema", { ...v, strength: 1 }, [g]).strength).toBe(1);
  });
});
