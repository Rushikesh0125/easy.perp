import { calc, cosI, isTrade, JUPITER, MARKETS, type Pt, type TradeInput } from "@easyperp/core";
import { describe, expect, it } from "vitest";
import { type CoachAi, type CoachCaller, coach, validateCoach } from "../src/ai/coach";

const m = MARKETS.SOL!;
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
  for (let t = 0; t <= 4.001; t += 0.25) o.push({ t, p: m.price * cosI(A, t) });
  return o;
};
const inp: TradeInput = {
  m,
  venue: JUPITER,
  mode: "draw",
  path: dipPath(),
  budget: 50,
  entryMode: "now",
  exitMode: "tight",
  lev: 5,
  balance: 500,
};
const c = calc(inp);
if (!isTrade(c)) throw new Error("no trade");

const rules = await coach(inp, c, null);
const facts = rules.facts as { options: Record<string, Record<string, number>> };

describe("coach", () => {
  it("works without AI: rule notes and options for every alternative", () => {
    expect(rules.source).toBe("rules");
    expect(rules.reason).toBe("ai not configured");
    expect(rules.notes.length).toBeGreaterThanOrEqual(2);
    expect(rules.options.map((o) => o.id)).toEqual(Object.keys(facts.options));
  });

  it("keeps Claude's lines when every number is a fact", () => {
    const cur = facts.options.current!;
    const dip = facts.options.dip!;
    const out: CoachAi = {
      notes: [
        { tone: "challenge", text: "Your dip crosses the exit, so the dip itself would close the trade." },
        { tone: "support", text: "The line ends in 4h, a normal window for this market." },
      ],
      options: [
        { id: "current", take: `Risks $${cur.loss_at_exit_usd} to make $${cur.gain_at_target_usd}.` },
        { id: "dip", take: `Waits for $${dip.entry}; it may never fill.` },
      ],
      summary: "Waiting for the dip trades certainty of a fill for a better entry.",
    };
    const v = validateCoach(out, rules.facts, rules);
    expect(v.source).toBe("ai");
    expect(v.dropped).toBe(0);
    expect(v.notes[0]!.tone).toBe("r");
    expect(v.options.find((o) => o.id === "dip")!.take).toContain(String(dip.entry));
    expect(v.summary).not.toBeNull();
  });

  it("drops invented numbers and falls back to the rule text for that item", () => {
    const out: CoachAi = {
      notes: [{ tone: "support", text: "SOL is heading to $250 this week." }],
      options: [{ id: "current", take: "This makes $9,999 easily." }],
      summary: "Expect 37.4% upside.",
    };
    const v = validateCoach(out, rules.facts, rules);
    expect(v.source).toBe("rules");
    expect(v.dropped).toBe(3);
    expect(v.notes).toEqual(rules.notes);
    expect(v.options).toEqual(rules.options);
    expect(v.summary).toBeNull();
  });

  it("falls back on refusal, unreadable output and errors", async () => {
    const refused: CoachCaller = async () => ({ output: null, refused: true });
    const broken: CoachCaller = async () => ({ output: null, refused: false });
    const boom: CoachCaller = async () => {
      throw new Error("timeout");
    };
    expect((await coach(inp, c, refused)).reason).toBe("declined");
    expect((await coach(inp, c, broken)).reason).toBe("unreadable output");
    const e = await coach(inp, c, boom);
    expect(e.reason).toBe("ai unavailable");
    expect(e.options.length).toBe(rules.options.length);
  });
});
