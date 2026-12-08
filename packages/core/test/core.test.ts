import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  calc,
  cosI,
  fmtDur,
  isTrade,
  JUPITER,
  LEGACY_SIM,
  MARKETS,
  type Market,
  type Pt,
  practiceOutcome,
  SCENARIOS,
  SIM_SCENARIOS,
  settle,
  signals,
  type Trade,
  type TradeInput,
} from "../src";

/* The prototype's model.js is the reference for the legacy venue, with one deliberate change: "At the dip" now
   enters at the drawn low itself, where the prototype entered 0.4% before it (2026-12-08). */
const PROTO_DIP_ENTRY = "const entry=entryMode==='dip'?dip.p*(1+g*.004):now;";
const protoRaw = readFileSync(fileURLToPath(new URL("../../../prototype/model.js", import.meta.url)), "utf8");
if (!protoRaw.includes(PROTO_DIP_ENTRY)) throw new Error("prototype dip entry changed; update PROTO_DIP_ENTRY");
const protoSrc = protoRaw.replace(PROTO_DIP_ENTRY, "const entry=entryMode==='dip'?dip.p:now;");
const win: Record<string, any> = {};
runInNewContext(protoSrc, { window: win, Math });
const EP = win.EP;

const DIP_PATH = (P: number): Pt[] => {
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
const solLegacy: Market = { ...MARKETS.SOL!, carry: 0.0001 };
const base = (m: Market, venue = LEGACY_SIM): TradeInput => ({
  m,
  venue,
  mode: "draw",
  path: DIP_PATH(m.price),
  budget: 50,
  entryMode: "now",
  exitMode: "tight",
  lev: 5,
  balance: 500,
});
const T = (r: ReturnType<typeof calc>) => {
  if (!isTrade(r)) throw new Error("expected a trade");
  return r;
};

describe("legacy venue reproduces the prototype exactly", () => {
  const cases: [string, Partial<TradeInput>][] = [
    ["as drawn", {}],
    ["wait for dip", { entryMode: "dip" }],
    ["wider exit", { exitMode: "wide" }],
    ["10x", { lev: 10 }],
    ["quick pick down", { mode: "updown", dir: "down", horizon: 4, conf: 70, path: undefined }],
    ["balance capped", { balance: 20 }],
  ];
  for (const [name, ov] of cases) {
    it(name, () => {
      const inp = { ...base(solLegacy), ...ov };
      const ours = T(calc(inp));
      const ref = EP.calc({ ...inp, m: { ...EP.MARKETS.SOL } });
      for (const k of ["E", "coll", "entry", "stop", "target", "fees", "net", "loss", "liq"] as const)
        expect(ours[k], k).toBeCloseTo(ref[k], 9);
      expect(ours.carry).toBeCloseTo(ref.funding, 9);
      expect(!!ours.conflict).toBe(!!ref.conflict);
    });
  }
});

describe("dip conflict", () => {
  const inp = base(MARKETS.SOL!, JUPITER);
  it("a tight exit inside the drawn dip is flagged", () => {
    const c = T(calc(inp));
    expect(c.dip).not.toBeNull();
    expect(c.conflict).not.toBeNull();
  });
  it("both fixes clear it, and the wider exit shrinks the position", () => {
    const tight = T(calc(inp));
    const dip = T(calc(inp, { entryMode: "dip" }));
    const wide = T(calc(inp, { exitMode: "wide" }));
    expect(dip.conflict).toBeNull();
    expect(wide.conflict).toBeNull();
    expect(wide.E).toBeLessThan(tight.E);
  });
  it('"At the dip" enters at the drawn low exactly (the drawn high, for a short)', () => {
    const long = T(calc(inp, { entryMode: "dip" }));
    expect(long.entryMode).toBe("dip");
    expect(long.entry).toBe(long.dip!.p);
    expect(long.entry).toBe(Math.min(...inp.path!.slice(0, -1).map((q) => q.p)));
    // Mirror the line around the price for a short: dip becomes a bounce, entry its high.
    const P = inp.m.price;
    const short = T(calc({ ...inp, path: inp.path!.map((q) => ({ t: q.t, p: 2 * P - q.p })) }, { entryMode: "dip" }));
    expect(short.entryMode).toBe("dip");
    expect(short.entry).toBe(short.dip!.p);
    expect(short.entry).toBe(Math.max(...short.path.slice(0, -1).map((q) => q.p)));
  });
  it("a flat drawing is rejected", () => {
    const P = MARKETS.SOL!.price;
    expect(
      calc({
        ...inp,
        path: [
          { t: 0, p: P },
          { t: 2, p: P * 1.001 },
        ],
      }),
    ).toEqual({ tooFlat: true });
  });
});

describe("Jupiter venue", () => {
  const c = T(calc(base(MARKETS.SOL!, JUPITER)));
  it("charges 0.06% to open and to close", () => {
    expect(c.feeOpen).toBeCloseTo(c.E * 0.0006, 9);
    expect(c.feeClose).toBeCloseTo(c.E * 0.0006, 9);
  });
  it("borrow is a cost on both sides", () => {
    const up = T(calc(base(MARKETS.SOL!, JUPITER)));
    const down = T(calc({ ...base(MARKETS.SOL!, JUPITER), mode: "updown", dir: "down", path: undefined }));
    expect(up.carry).toBeGreaterThan(0);
    expect(down.carry).toBeGreaterThan(0);
  });
  it("loss at the planned exit plus expected price impact equals the risk budget", () => {
    expect(c.loss + c.E * JUPITER.impact).toBeCloseTo(50, 6);
  });
  it("leverage changes collateral and forced close, not gain or loss", () => {
    const inp = { ...base(MARKETS.SOL!, JUPITER), balance: undefined };
    const l3 = T(calc(inp, { lev: 3 }));
    const l10 = T(calc(inp, { lev: 10 }));
    expect(l3.net).toBeCloseTo(l10.net, 9);
    expect(l3.loss).toBeCloseTo(l10.loss, 9);
    expect(l3.coll).toBeGreaterThan(l10.coll);
    expect(l3.liq).toBeLessThan(l10.liq);
  });
  it("flags collateral under the $10 minimum", () => {
    expect(T(calc({ ...base(MARKETS.SOL!, JUPITER), budget: 1, lev: 10 })).belowMin).toBe(true);
    expect(c.belowMin).toBe(false);
  });
  it("signals speak pool language", () => {
    const h = signals(c, MARKETS.SOL!, JUPITER).map((s) => s.h);
    expect(h).toContain("Pool has room");
  });
});

describe("receipt reconciliation", () => {
  it("price result − fees − carry = net, and returned = collateral + net", () => {
    const c: Trade = T(calc(base(MARKETS.SOL!, JUPITER)));
    const r = settle(
      { g: c.g, E: c.E, entryPrice: c.entry, coll: c.coll, feeOpen: c.feeOpen, carryPaid: 0.37 },
      c.entry * 1.01,
      "manual",
      JUPITER,
    );
    expect(r.priceResult - r.fees - r.carry - r.net).toBeCloseTo(0, 12);
    expect(r.returned - (r.coll + r.net)).toBeCloseTo(0, 12);
  });
});

/* The prototype's pracOutcome (from app.js), run on the prototype's own calc, as the reference. */
function protoPrac(c: any, s: any) {
  const A = s.actual,
    g = c.g;
  let filled: number | null = c.entryMode === "now" ? 0 : null,
    exitT: number | null = null,
    exitP = 0;
  for (const q of A) {
    if (filled === null) {
      if (g * (q.p - c.entry) <= 0) filled = q.t;
      continue;
    }
    if (q.t <= filled) continue;
    if (g * (q.p - c.stop) <= 0) {
      exitT = q.t;
      exitP = c.stop;
      break;
    }
    if (g * (q.p - c.target) >= 0) {
      exitT = q.t;
      exitP = c.target;
      break;
    }
  }
  if (filled === null) return 0;
  if (exitT === null) {
    exitT = A[A.length - 1].t;
    exitP = A[A.length - 1].p;
  }
  const gross = (c.E * g * (exitP - c.entry)) / c.entry,
    fees = c.E * (c.feeIn + EP.FEE.taker),
    fund = c.E * s.fund * g * ((exitT as number) - filled);
  return gross - fees - fund;
}

describe("practice replays match the prototype under the legacy venue", () => {
  for (const [si, s0] of SIM_SCENARIOS.entries()) {
    const s = { ...s0, carry: EP.SCENARIOS[si].fund };
    const A: [number, number][] = [
      [0, 1],
      [0.6, 0.99],
      [1.4, 0.975],
      [2.4, 1.0],
      [4, 1.06],
    ];
    const path: Pt[] = [];
    for (let t = 0; t <= 4.001; t += 0.25) path.push({ t, p: s.price * cosI(A, t) });
    const inp: TradeInput = {
      m: s,
      venue: LEGACY_SIM,
      mode: "draw",
      path,
      budget: 50,
      entryMode: "now",
      exitMode: "tight",
      lev: 5,
      balance: 1000,
    };
    for (const [n, ov] of [
      ["as drawn", {}],
      ["wider exit", { exitMode: "wide" }],
      ["wait for dip", { entryMode: "dip" }],
    ] as const) {
      it(`${s.title}: ${n}`, () => {
        const ours = practiceOutcome(T(calc(inp, ov)), s, LEGACY_SIM).net;
        const ref = protoPrac(EP.calc({ ...inp, m: EP.SCENARIOS[si] }, ov), EP.SCENARIOS[si]);
        expect(ours).toBeCloseTo(ref, 9);
      });
    }
  }
});

describe("real practice scenarios", () => {
  it("are loaded from real history with 12h before and 6h after", () => {
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(3);
    for (const s of SCENARIOS) {
      expect(s.hist[0]!.t).toBeCloseTo(-12, 1);
      expect(s.hist[s.hist.length - 1]).toEqual({ t: 0, p: s.price });
      expect(s.actual[0]).toEqual({ t: 0, p: s.price });
      expect(s.actual[s.actual.length - 1]!.t).toBeCloseTo(6, 1);
    }
  });
  it("can be played: a straight-line call gets an outcome", () => {
    for (const s of SCENARIOS) {
      const path: Pt[] = [0, 1, 2, 3, 4].map((t) => ({ t, p: s.price * (1 + 0.01 * t) }));
      const c = T(
        calc({
          m: s,
          venue: JUPITER,
          mode: "draw",
          path,
          budget: 50,
          entryMode: "now",
          exitMode: "tight",
          lev: 5,
          balance: 1000,
        }),
      );
      const o = practiceOutcome(c, s, JUPITER);
      expect(["exit", "target", "time"]).toContain(o.reason);
      expect(Number.isFinite(o.net)).toBe(true);
    }
  });
});

describe("horizon-aware distances", () => {
  const P = MARKETS.SOL!.price;
  const line = (hours: number, endPct: number): Pt[] =>
    [0, 0.25, 0.5, 0.75, 1].map((u) => ({ t: u * hours, p: P * (1 + endPct * u) }));
  const inp = (hours: number, endPct: number): TradeInput => ({
    m: MARKETS.SOL!,
    venue: JUPITER,
    mode: "draw",
    path: line(hours, endPct),
    budget: 50,
    entryMode: "now",
    exitMode: "tight",
    lev: 5,
    balance: 1e6,
  });
  it("puts the exit closer for short calls and further for long ones", () => {
    const d15 = T(calc(inp(0.25, 0.01))).stopDist;
    const d4h = T(calc(inp(4, 0.03))).stopDist;
    const d1d = T(calc(inp(24, 0.06))).stopDist;
    expect(d15).toBeLessThan(d4h);
    expect(d4h).toBeLessThan(d1d);
    expect(d4h).toBeCloseTo(MARKETS.SOL!.vol4h * 0.8, 9); // unchanged at 4h
  });
  it("formats short durations in 5-minute steps", () => {
    expect(fmtDur(0.25)).toBe("15m");
    expect(fmtDur(5 / 60)).toBe("5m");
    expect(fmtDur(24)).toBe("1d");
  });
});

describe("custom exit and extra targets", () => {
  const inp = { ...base(MARKETS.SOL!, JUPITER), balance: undefined };
  it("a user exit replaces the suggested one and sizing keeps the loss near the budget", () => {
    const def = T(calc(inp));
    const wider = T(calc({ ...inp, stopPrice: def.entry * 0.95 }));
    expect(wider.customExit).toBe(true);
    expect(wider.stop).toBeCloseTo(def.entry * 0.95, 9);
    expect(wider.E).toBeLessThan(def.E); // wider exit, smaller position
    expect(wider.loss + wider.E * JUPITER.impact).toBeCloseTo(50, 6);
  });
  it("ignores an exit on the wrong side of entry", () => {
    const c = T(calc({ ...inp, stopPrice: MARKETS.SOL!.price * 1.02 }));
    expect(c.customExit).toBe(false);
  });
  it("flags an exit beyond the forced-close price", () => {
    const c = T(calc({ ...inp, lev: 10, stopPrice: MARKETS.SOL!.price * 0.85 }));
    expect(c.exitPastForced).toBe(true);
  });
  it("extra targets split the position equally and blend the gain", () => {
    const one = T(calc(inp));
    const mid = one.entry + (one.target - one.entry) / 2;
    const two = T(calc({ ...inp, targets: [mid, one.target * 2, one.entry * 0.9] })); // out-of-range ones ignored
    expect(two.targets.map((t) => t.share)).toEqual([0.5, 0.5]);
    expect(two.targets[0]!.p).toBeCloseTo(mid, 9);
    const g1 = (one.E * (one.target - one.entry)) / one.entry;
    expect(two.gross).toBeCloseTo(
      (two.E * 0.5 * (mid - two.entry)) / two.entry + (two.E * 0.5 * (two.target - two.entry)) / two.entry,
      9,
    );
    expect(two.gross).toBeLessThan(g1);
  });
});
