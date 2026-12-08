import { describe, expect, it } from "vitest";
import { calc, isTrade, JUPITER, MARKETS, onVenue, PHOENIX, type TradeInput, venueById } from "../src";

const m = MARKETS.SOL!;
const base = (venue = PHOENIX, dir: "up" | "down" = "up"): TradeInput => ({
  m,
  venue,
  mode: "updown",
  dir,
  horizon: 4,
  conf: 70,
  budget: 10,
  entryMode: "now",
  exitMode: "tight",
  lev: 10,
  size: 20,
});

describe("Phoenix venue", () => {
  it("picks Phoenix by default and falls back to it for unknown ids", () => {
    expect(venueById(undefined).id).toBe("phoenix");
    expect(venueById("jupiter").id).toBe("jupiter");
    expect(venueById("nope").id).toBe("phoenix");
  });

  it("uses per-market leverage and margin", () => {
    expect(onVenue(PHOENIX, MARKETS.BTC!).maxLev).toBe(40);
    expect(onVenue(PHOENIX, MARKETS.SOL!).maxLev).toBe(25);
    expect(onVenue(PHOENIX, MARKETS.SOL!).mmr).toBeCloseTo(0.02);
    expect(onVenue(JUPITER, MARKETS.SOL!).maxLev).toBe(500);
  });

  it("charges taker fees each way and funding by side", () => {
    const long = calc(base(PHOENIX, "up"));
    const short = calc(base(PHOENIX, "down"));
    if (!isTrade(long) || !isTrade(short)) throw new Error("no trade");
    expect(long.feeOpen).toBeCloseTo(long.E * 0.00035, 6);
    expect(long.feeClose).toBeCloseTo(long.E * 0.00035, 6);
    // Positive funding: longs pay, shorts receive.
    expect(long.carry).toBeGreaterThan(0);
    expect(short.carry).toBeLessThan(0);
    // Forced close uses Phoenix's 2% maintenance margin at 25x.
    expect(long.liq).toBeCloseTo(long.entry * (1 - (1 / 10 - 0.02)), 6);
  });

  it("is cheaper per round trip than Jupiter for the same trade", () => {
    const p = calc(base(PHOENIX));
    const j = calc(base(JUPITER));
    if (!isTrade(p) || !isTrade(j)) throw new Error("no trade");
    expect(p.fees).toBeLessThan(j.fees);
  });
});
