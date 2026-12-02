import { describe, expect, it } from "vitest";
import { calc, cosI, isTrade, JUPITER, lineNotes, MARKETS, type Pt, type TradeInput, tradeOptions } from "../src";

const m = MARKETS.SOL!;
const P = m.price;
const dipPath = (): Pt[] => {
  const A: [number, number][] = [
    [0, 1],
    [0.5, 0.988],
    [1.25, 0.9715],
    [2, 0.99],
    [3, 1.0366],
    [4, 1.0772],
  ];
  const o: Pt[] = [];
  for (let t = 0; t <= 4.001; t += 0.25) o.push({ t, p: P * cosI(A, t) });
  return o;
};
const straight = (k: number): Pt[] => [
  { t: 0, p: P },
  { t: 4, p: P * k },
];
const inp = (over: Partial<TradeInput> = {}): TradeInput => ({
  m,
  venue: JUPITER,
  mode: "draw",
  path: dipPath(),
  budget: 50,
  entryMode: "now",
  exitMode: "tight",
  lev: 5,
  ...over,
});

describe("tradeOptions", () => {
  it("starts with the current setup and offers the dip fixes for a dip that hits the exit", () => {
    const o = tradeOptions(inp());
    const ids = o.map((x) => x.id);
    expect(ids[0]).toBe("current");
    expect(ids).toContain("dip");
    expect(ids).toContain("wide");
    expect(ids).not.toContain("room");
    expect(o.length).toBeLessThanOrEqual(5);
  });

  it("each option's numbers equal calc() with its patch applied", () => {
    for (const o of tradeOptions(inp())) {
      const c = calc({ ...inp(), ...o.patch });
      expect(isTrade(c)).toBe(true);
      if (!isTrade(c)) continue;
      expect(o.stats.loss).toBeCloseTo(c.loss, 9);
      expect(o.stats.coll).toBeCloseTo(c.coll, 9);
      expect(o.stats.entry).toBeCloseTo(c.entry, 9);
    }
  });

  it("lower leverage keeps gain and loss, adds collateral, moves the forced close away", () => {
    const o = tradeOptions(inp({ path: straight(1.03) }));
    const cur = o.find((x) => x.id === "current")!;
    const low = o.find((x) => x.id === "lowlev")!;
    expect(low.stats.loss).toBeCloseTo(cur.stats.loss, 6);
    expect(low.stats.coll).toBeGreaterThan(cur.stats.coll);
    expect(low.stats.forcedPct).toBeGreaterThan(cur.stats.forcedPct);
    expect(low.tags).toContain("safest-forced");
  });

  it("more room widens the exit and shrinks the position, loss stays near the budget", () => {
    const o = tradeOptions(inp({ path: straight(1.03) }));
    const cur = o.find((x) => x.id === "current")!;
    const room = o.find((x) => x.id === "room")!;
    expect(room.stats.exitPct).toBeGreaterThan(cur.stats.exitPct);
    expect(room.stats.size).toBeLessThan(cur.stats.size);
    expect(room.stats.loss).toBeLessThan(55);
    expect(room.tags).toContain("most-room");
  });

  it("take half early adds a midpoint target and lowers the full-target gain", () => {
    const o = tradeOptions(inp({ path: straight(1.03) }));
    const half = o.find((x) => x.id === "half")!;
    const cur = o.find((x) => x.id === "current")!;
    expect(half.patch.targets).toHaveLength(1);
    expect(half.stats.earlyShare).toBeCloseTo(0.5, 9);
    expect(half.stats.gain).toBeLessThan(cur.stats.gain);
  });

  it("no options for a flat line", () => {
    expect(tradeOptions(inp({ path: straight(1.0001) }))).toEqual([]);
  });
});

describe("lineNotes", () => {
  it("flags a target much bigger than the usual move", () => {
    const c = calc(inp({ path: straight(1.2) }));
    if (!isTrade(c)) throw new Error("no trade");
    const n = lineNotes(c, m);
    expect(n[0]!.tone).toBe("r");
    expect(n[0]!.text).toMatch(/usual move/);
  });

  it("flags a drawn dip that crosses the exit", () => {
    const c = calc(inp());
    if (!isTrade(c)) throw new Error("no trade");
    expect(lineNotes(c, m).some((x) => /dips through the exit/.test(x.text))).toBe(true);
  });
});
