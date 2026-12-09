import { calc, cosI, isTrade, JUPITER, MARKETS, type Pt, type Trade } from "@easyperp/core";
import { describe, expect, it } from "vitest";
import { type AiOutput, type Caller, explain, OUTPUT_SCHEMA, validateOutput } from "../src/ai/explain";
import { allowedNumbers, buildFacts, numbersCheck } from "../src/ai/facts";

const m = MARKETS.SOL!;
const dipPath = (): Pt[] => {
  const A: [number, number][] = [[0, 1], [0.5, 0.988], [1.25, 0.9715], [2, 0.99], [3, 1.0366], [4, 1.0772]];
  const o: Pt[] = [];
  for (let t = 0; t <= 4.001; t += 0.25) o.push({ t, p: m.price * cosI(A, t) });
  return o;
};
const trade = (): Trade => {
  const c = calc({ m, venue: JUPITER, mode: "draw", path: dipPath(), budget: 50, entryMode: "now", exitMode: "tight", lev: 5, balance: 500 });
  if (!isTrade(c)) throw new Error("no trade");
  return c;
};

describe("facts", () => {
  const f = buildFacts(trade(), m);
  it("include the core numbers and the dip conflict", () => {
    expect(f.market).toBe("SOL");
    expect(f.entry).toBe(98.4);
    expect(f.exit_inside_drawn_dip).toBe(true);
    expect(typeof f.drawn_dip_price).toBe("number");
    expect(f.loss_at_exit_usd).toBeGreaterThan(0);
  });
  it("allow numbers that are facts (with display rounding) and reject others", () => {
    const allowed = allowedNumbers(f);
    expect(numbersCheck(`Exit at $${f.planned_exit}, entry ${f.entry}`, allowed).ok).toBe(true);
    expect(numbersCheck(`Risk about $${f.loss_at_exit_usd} over ${f.horizon_hours}h`, allowed).ok).toBe(true);
    expect(numbersCheck("Price will hit $250 by Friday", allowed)).toEqual({ ok: false, bad: ["$250"] });
    expect(numbersCheck("A move of 37.4% is likely", allowed).ok).toBe(false);
    expect(numbersCheck("Strong support in the last 12h", allowed).ok).toBe(true);
  });
  it("reject lines that copy a facts key name", () => {
    const allowed = allowedNumbers(f);
    expect(numbersCheck(`A reward_to_risk of ${f.reward_to_risk}.`, allowed)).toEqual({ ok: false, bad: ["reward_to_risk"] });
    expect(numbersCheck(`A reward to risk of ${f.reward_to_risk}.`, allowed).ok).toBe(true);
    expect(numbersCheck("Your exit sits inside the drawn dip", allowed).ok).toBe(true);
  });
});

describe("validateOutput", () => {
  const c = trade();
  const f = buildFacts(c, m);
  const rules = [{ t: "g" as const, l: 3 as const, h: "rule", tip: "rule tip" }];
  const good: AiOutput = {
    signals: [
      { tone: "challenge", strength: 4, label: "Exit sits inside your dip", tip: `Your planned exit at $${f.planned_exit} is above the dip you drew at $${f.drawn_dip_price}.` },
      { tone: "support", strength: 3, label: "Reward beats risk", tip: `You'd gain about ${f.reward_to_risk}x what you could lose.` },
      { tone: "challenge", strength: 2, label: "Costs", tip: "Fees take $999 of the gain." }, // invented number
    ],
    summary: `Sized so the planned exit loses about $${f.loss_at_exit_usd}.`,
  };
  it("keeps grounded lines and drops lines with invented numbers", () => {
    const r = validateOutput(good, f, rules);
    expect(r.source).toBe("ai");
    expect(r.signals.map((s) => s.h)).toEqual(["Exit sits inside your dip", "Reward beats risk"]);
    expect(r.signals[0]).toMatchObject({ t: "r", l: 4 });
    expect(r.dropped).toBe(1);
    expect(r.summary).toContain(String(f.loss_at_exit_usd));
  });
  it("falls back to rules when fewer than 2 signals survive", () => {
    const r = validateOutput({ signals: [good.signals[2]!], summary: "Price goes to $500." }, f, rules);
    expect(r).toMatchObject({ source: "rules", signals: rules, summary: null });
  });
  it("drops malformed entries (bad tone or strength)", () => {
    const r = validateOutput({ signals: [{ ...good.signals[0]!, strength: 9 }, { ...good.signals[1]!, tone: "maybe" as never }, good.signals[1]!, good.signals[0]!], summary: "" }, f, rules);
    expect(r.signals).toHaveLength(2);
    expect(r.dropped).toBe(2);
  });
  it("schema is strict JSON (no extra properties)", () => {
    expect(OUTPUT_SCHEMA.additionalProperties).toBe(false);
    expect(OUTPUT_SCHEMA.properties.signals.items.additionalProperties).toBe(false);
  });
});

describe("explain", () => {
  const c = trade();
  const f = buildFacts(c, m);
  const ok: Caller = async () => ({
    output: {
      signals: [
        { tone: "challenge", strength: 4, label: "Exit inside your dip", tip: `Exit $${f.planned_exit} is hit before the rally you drew.` },
        { tone: "support", strength: 3, label: "Clear target", tip: `Target $${f.target} is ${f.target_distance_pct}% away.` },
      ],
      summary: "The tight exit keeps the loss small but sits inside your drawn dip.",
    },
    refused: false,
  });
  it("uses AI output when it passes", async () => expect((await explain(c, m, ok)).source).toBe("ai"));
  it("falls back to rules without a key", async () => expect(await explain(c, m, null)).toMatchObject({ source: "rules", reason: "ai not configured" }));
  it("falls back to rules on refusal", async () =>
    expect(await explain(c, m, async () => ({ output: null, refused: true }))).toMatchObject({ source: "rules", reason: "declined" }));
  it("falls back to rules on network errors", async () =>
    expect(
      await explain(c, m, async () => {
        throw new Error("timeout");
      }),
    ).toMatchObject({ source: "rules", reason: "ai unavailable" }));
  it("rule fallback still carries the core signals", async () => expect((await explain(c, m, null)).signals.length).toBe(5));
});
