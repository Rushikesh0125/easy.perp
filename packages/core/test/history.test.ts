import { describe, expect, it } from "vitest";
import { changePct, fromCoinbase, toHist, vol4hFrom } from "../src";

describe("history", () => {
  const now = 1_800_000_000;
  // Coinbase: [time, low, high, open, close, volume], newest first
  const rows = [
    [now - 900, 99, 103, 100, 101, 0],
    [now - 1800, 1, 1, 1, 100, 0],
    [now - 86400, 1, 1, 1, 90, 0],
    ["bad"] as unknown as number[],
  ];
  it("parses Coinbase rows oldest-first and drops junk", () => {
    expect(fromCoinbase(rows)).toEqual([
      [now - 86400, 90, 1, 1, 1],
      [now - 1800, 100, 1, 1, 1],
      [now - 900, 101, 100, 103, 99],
    ]);
  });
  it("builds chart history in hours ending at the live price", () => {
    const h = toHist(fromCoinbase(rows), now, 102);
    expect(h).toEqual([
      { t: -0.5, p: 100, o: 1, h: 1, l: 1 },
      { t: -0.25, p: 101, o: 100, h: 103, l: 99 },
      { t: 0, p: 102 },
    ]);
  });
  it("still reads older close-only candles", () => {
    expect(toHist([[now - 900, 101]], now, 102)).toEqual([
      { t: -0.25, p: 101 },
      { t: 0, p: 102 },
    ]);
  });
  it("computes change over the span", () => expect(changePct(fromCoinbase(rows), 99)).toBe(10));
  it("estimates a clamped 4h volatility", () => {
    const flat = Array.from({ length: 50 }, (_, i) => [i * 900, 100] as [number, number]);
    expect(vol4hFrom(flat, 0.03)).toBe(0.008);
    const wild = Array.from({ length: 50 }, (_, i) => [i * 900, i % 2 ? 130 : 70] as [number, number]);
    expect(vol4hFrom(wild, 0.03)).toBe(0.08);
    expect(vol4hFrom([[0, 1]], 0.03)).toBe(0.03);
  });
});
