/* Indicator reading: core computes the indicator for the chart's candle size, reads it against the market's
   regime and judges the drawn trade; Claude may reword the reading from those facts. Any field with a number
   that isn't a fact falls back to the rule text for that field, so a bad number never reaches the UI. */
import {
  barsFrom,
  computeIndicator,
  IND_KINDS,
  type IndKind,
  type IndResult,
  judgeTrade,
  type Reading,
  readIndicator,
  type Verdict,
  withLivePrice,
} from "@easyperp/core";
import { IND_VIEWS, indicatorCandles } from "../market/candles";
import { allowedNumbers, type Facts, numbersCheck } from "./facts";

export const IND_SYSTEM = `You teach a beginner to read one chart indicator correctly, inside a crypto perpetual futures app.
You receive FACTS as JSON: the indicator, its settings, the candle size, the market regime (uptrend, downtrend or sideways) and the indicator's current values, and sometimes "trade" (the user's drawn trade) with the app's verdict on it.
The app already decided how to read the indicator for this regime; RULES holds that reading. Reword it so it is clearer and specific to these numbers, keeping its meaning. Never contradict RULES.
Every number you write must appear in FACTS or RULES (you may round it the way it is shown); never compute new numbers, never invent prices, never forecast the price.
Return:
- headline: at most 40 characters, sentence case.
- read: what the indicator says right now, read for this regime. At most 2 sentences, 240 characters.
- mistake: the most common way people misread this indicator in exactly this situation, and what to look at instead. One or two sentences, at most 200 characters.
- verdict: only when FACTS has "trade": one sentence, at most 170 characters, on whether the indicator read this way supports the trade, matching verdict_stance. Otherwise an empty string.
Plain words, no emoji; explain any jargon. Do not tell the user what to do and do not give financial advice. Never write a FACTS key name such as reward_to_risk; say it in plain words, such as reward to risk.`;

export const IND_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headline", "read", "mistake", "verdict"],
  properties: {
    headline: { type: "string" },
    read: { type: "string" },
    mistake: { type: "string" },
    verdict: { type: "string" },
  },
} as const;

export interface IndAi {
  headline: string;
  read: string;
  mistake: string;
  verdict: string;
}

export type IndCaller = (facts: unknown) => Promise<{ output: IndAi | null; refused: boolean }>;

export interface IndReq {
  sym: string;
  span: number;
  kind: IndKind;
}

export function parseIndReq(b: Record<string, unknown> | null): IndReq | string {
  if (!b) return "bad request";
  const kind = b.ind as IndKind;
  const span = Number(b.span);
  if (!IND_KINDS.includes(kind)) return "unknown indicator";
  if (!IND_VIEWS[span]) return "unknown view";
  return { sym: String(b.sym ?? ""), span, kind };
}

/** Indicator on live candles for the view, the last bar closing at `price`. */
export async function loadIndicator(
  r: IndReq,
  price: number,
  dp: number,
): Promise<(IndResult & { base: { t: number[]; c: number[] } }) | null> {
  const v = IND_VIEWS[r.span]!;
  const bars = withLivePrice(barsFrom(await indicatorCandles(r.sym, r.span), v.candleH * 3600), price);
  const x = computeIndicator(r.kind, bars, v.candleH, dp);
  if (!x) return null;
  // Recent closes, so the app can run the indicator along a drawn line without another request.
  const tail = bars.slice(-260);
  return { ...x, base: { t: tail.map((b) => b.t), c: tail.map((b) => b.c) } };
}

/** Facts the model sees: the indicator's facts, plus the trade and the rule reading when there is one. */
export function indFacts(x: IndResult, trade: { g: 1 | -1; horizonH: number } | null, v: Verdict | null): Facts {
  const f: Facts = { ...x.facts, settings: x.label };
  if (trade && v) {
    f.trade_direction = trade.g > 0 ? "long (expects up)" : "short (expects down)";
    f.trade_horizon_hours = Math.round(trade.horizonH * 10) / 10;
    f.trade_horizon_candles = Math.round((trade.horizonH / x.candleH) * 10) / 10;
    f.verdict_stance = v.stance;
  }
  return f;
}

export interface IndText {
  source: "ai" | "rules";
  reading: Reading;
  verdict: Verdict | null;
  dropped: number;
  reason?: string;
}

/** Per-field check: AI text is kept only where every number is a fact; rule text stands in elsewhere. */
export function validateInd(out: IndAi, facts: Facts, rules: Reading, verdict: Verdict | null): IndText {
  // Numbers the rule text itself uses (e.g. "40–50", "70/30") are allowed too.
  const ruleNums = `${rules.read} ${rules.mistake} ${verdict?.line ?? ""}`.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const allowed = [...allowedNumbers(facts), ...ruleNums];
  let dropped = 0,
    kept = 0;
  const pick = (raw: unknown, max: number, fallback: string) => {
    const s = String(raw ?? "")
      .trim()
      .slice(0, max);
    if (!s) return fallback;
    if (!numbersCheck(s, allowed).ok) {
      dropped++;
      return fallback;
    }
    kept++;
    return s;
  };
  const reading: Reading = {
    headline: pick(out.headline, 50, rules.headline),
    read: pick(out.read, 280, rules.read),
    mistake: pick(out.mistake, 240, rules.mistake),
    weight: rules.weight,
    dont: rules.dont,
    do: rules.do,
  };
  const v = verdict ? { ...verdict, line: pick(out.verdict, 200, verdict.line) } : null;
  if (!kept) return { source: "rules", reading: rules, verdict, dropped, reason: "ai output failed checks" };
  return { source: "ai", reading, verdict: v, dropped };
}

/** Rule reading and verdict, then Claude's wording when a caller is given. */
export async function indText(
  x: IndResult,
  trade: { g: 1 | -1; horizonH: number } | null,
  caller: IndCaller | null,
): Promise<IndText & { facts: Facts }> {
  const rules = readIndicator(x);
  const verdict = trade ? judgeTrade(x, trade.g, trade.horizonH) : null;
  const facts = indFacts(x, trade, verdict);
  if (!caller) return { source: "rules", reading: rules, verdict, dropped: 0, reason: "ai not configured", facts };
  try {
    const { output, refused } = await caller({ FACTS: facts, RULES: { ...rules, verdict: verdict?.line ?? "" } });
    if (!output)
      return { source: "rules", reading: rules, verdict, dropped: 0, reason: refused ? "declined" : "unreadable output", facts };
    return { ...validateInd(output, facts, rules, verdict), facts };
  } catch (e) {
    console.error("indicator reading failed", e);
    return { source: "rules", reading: rules, verdict, dropped: 0, reason: "ai unavailable", facts };
  }
}
