import { type Bar, computeIndicator, judgeTrade, readIndicator } from "@easyperp/core";
import { describe, expect, it } from "vitest";
import { type IndCaller, indFacts, indText, parseIndReq, validateInd } from "../src/ai/indicator";

const bars: Bar[] = Array.from({ length: 200 }, (_x, i) => {
  const c = 100 + i * 0.4 + Math.sin(i / 2) * 0.6;
  return { t: 1_700_000_000 + i * 3600, o: c - 0.2, h: c + 0.3, l: c - 0.4, c };
});
const x = computeIndicator("rsi", bars, 1)!;
const trade = { g: -1 as const, horizonH: 8 };

describe("indicator request", () => {
  it("accepts known views and indicators only", () => {
    expect(parseIndReq({ sym: "SOL", span: 16, ind: "rsi" })).toEqual({ sym: "SOL", span: 16, kind: "rsi" });
    expect(parseIndReq({ sym: "SOL", span: 5, ind: "rsi" })).toBe("unknown view");
    expect(parseIndReq({ sym: "SOL", span: 16, ind: "stoch" })).toBe("unknown indicator");
  });
});

describe("indicator wording", () => {
  const rules = readIndicator(x);
  const v = judgeTrade(x, trade.g, trade.horizonH);
  const facts = indFacts(x, trade, v);

  it("facts carry the trade and the verdict stance", () => {
    expect(facts.trade_horizon_candles).toBe(8);
    expect(facts.verdict_stance).toBe("disagrees");
    expect(facts.zone_upper).toBe(80);
  });
  it("keeps AI fields with fact numbers and falls back per field otherwise", () => {
    const out = validateInd(
      {
        headline: "Strong trend, not a sell",
        read: `RSI is ${facts.rsi_now}; in this uptrend watch ${facts.zone_lower} and ${facts.zone_upper}.`,
        mistake: "RSI will reach 93 next week, so sell now.",
        verdict: "Shorting here fights the trend.",
      },
      facts,
      rules,
      v,
    );
    expect(out.source).toBe("ai");
    expect(out.reading.read).toContain(String(facts.rsi_now));
    expect(out.reading.mistake).toBe(rules.mistake);
    expect(out.dropped).toBe(1);
    expect(out.verdict!.line).toBe("Shorting here fights the trend.");
    expect(out.reading.weight).toBe(rules.weight);
  });
  it("uses the rules when nothing survives, or without AI", async () => {
    const bad = validateInd({ headline: "Up 999%", read: "Target 12345", mistake: "", verdict: "" }, facts, rules, v);
    expect(bad.source).toBe("rules");
    expect((await indText(x, trade, null)).reading).toEqual(rules);
    const failing: IndCaller = async () => {
      throw new Error("down");
    };
    expect((await indText(x, null, failing)).reason).toBe("ai unavailable");
  });
});
