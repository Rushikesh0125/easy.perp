/* Trade coach: notes on the drawn line and a comparison of alternative setups. Core builds the options and
   rule-based wording; Claude may reword them from the facts below. Any line with a number that isn't a fact
   falls back to the rule text for that item, so a bad number never reaches the UI. */
import {
  type LineNote,
  lineNotes,
  type Market,
  type OptionId,
  type Trade,
  type TradeInput,
  type TradeOption,
  tradeOptions,
} from "@easyperp/core";
import { buildFacts, type Facts, numbersCheck } from "./facts";

export const COACH_SYSTEM = `You are the trade coach inside a beginner-friendly crypto perpetual futures app. The user drew a price line on a chart; the app turned it into a trade and built alternative setups of the same idea.
You receive FACTS as JSON: "trade" (the current setup and market context), "line" (what the drawn line asks of the market) and "options" (each alternative with the same numbers).
Every number you write must appear in FACTS (you may round it the way it is shown); never compute new numbers, never invent prices, never forecast the price.
Return:
- notes: 2 to 4 short observations about the drawn line itself (size of the move vs the typical move, 12h high/low, the 4h trend, a dip that crosses the exit). tone is "support", "challenge" or "neutral". Each at most 120 characters.
- options: one entry per option id in FACTS, with "take": one sentence, at most 130 characters, on what this setup trades off compared with the current one (room vs size, collateral vs forced close, waiting vs certainty of fill, locking gain vs full gain). For "current", describe its main strength or weakness.
- summary: one sentence, at most 150 characters, contrasting the two most different options.
Plain words, no emoji, no jargon without explanation. Do not tell the user what to do and do not give financial advice; describe trade-offs. Never write a FACTS key name such as reward_to_risk; say it in plain words, such as reward to risk.`;

const OPTION_IDS: OptionId[] = ["current", "dip", "wide", "room", "lowlev", "half"];

export const COACH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["notes", "options", "summary"],
  properties: {
    notes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tone", "text"],
        properties: {
          tone: { type: "string", enum: ["support", "challenge", "neutral"] },
          text: { type: "string" },
        },
      },
    },
    options: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "take"],
        properties: { id: { type: "string", enum: OPTION_IDS }, take: { type: "string" } },
      },
    },
    summary: { type: "string" },
  },
} as const;

export interface CoachAi {
  notes: { tone: "support" | "challenge" | "neutral"; text: string }[];
  options: { id: OptionId; take: string }[];
  summary: string;
}

export interface Coach {
  source: "ai" | "rules";
  notes: LineNote[];
  options: TradeOption[];
  summary: string | null;
  dropped: number;
  reason?: string;
}

const r = (v: number, dp = 2) => Math.round(v * 10 ** dp) / 10 ** dp;

export function coachFacts(c: Trade, m: Market, opts: TradeOption[]) {
  const typ = Math.sqrt(Math.max(c.tEnd, 1 / 60) / 4) * m.vol4h;
  const move = Math.abs(c.target - c.entry) / c.entry;
  const options: Record<string, Facts> = {};
  for (const o of opts)
    options[o.id] = {
      title: o.title,
      gain_at_target_usd: r(o.stats.gain, 0),
      loss_at_exit_usd: r(o.stats.loss, 0),
      reward_to_risk: r(o.stats.rr, 1),
      collateral_usd: r(o.stats.coll, 0),
      position_usd: r(o.stats.size, 0),
      leverage_x: o.stats.lev,
      costs_usd: r(o.stats.costs, 2),
      entry: r(o.stats.entry, m.dp),
      exit: r(o.stats.exit, m.dp),
      exit_distance_pct: r(o.stats.exitPct, 1),
      exit_in_typical_moves: r(o.stats.exitInMoves, 1),
      forced_close_distance_pct: r(o.stats.forcedPct, 1),
      waits_for_dip: o.stats.waits,
      closes_early_pct: r(o.stats.earlyShare * 100, 0),
      leads_on: o.tags.join(", ") || "none",
      problem: o.warn ?? "none",
    };
  return {
    trade: buildFacts(c, m),
    line: {
      target_move_pct: r(move * 100, 1),
      typical_move_pct: r(typ * 100, 1),
      target_vs_typical_x: r(typ > 0 ? move / typ : 0, 1),
      horizon_hours: r(c.tEnd, 2),
      horizon_minutes: Math.round(c.tEnd * 60),
    },
    options,
  };
}

/** Every number anywhere in the facts (and its absolute value), plus window labels. */
export function allNumbers(x: unknown, out: number[] = [12, 24, 4]): number[] {
  if (typeof x === "number" && Number.isFinite(x)) out.push(x, Math.abs(x));
  else if (x && typeof x === "object") for (const v of Object.values(x)) allNumbers(v, out);
  return out;
}

const TONE = { support: "g", challenge: "r", neutral: "n" } as const;

/** Keeps Claude's lines whose numbers are all facts; anything else falls back to the rule text for that item. */
export function validateCoach(out: CoachAi, facts: unknown, rules: { notes: LineNote[]; options: TradeOption[] }): Coach {
  const allowed = allNumbers(facts);
  let dropped = 0;
  const clean = (s: unknown, max: number) =>
    String(s ?? "")
      .trim()
      .slice(0, max);
  const notes: LineNote[] = [];
  for (const n of out.notes ?? []) {
    const text = clean(n.text, 160);
    if (!text || !(n.tone in TONE) || !numbersCheck(text, allowed).ok) {
      dropped++;
      continue;
    }
    notes.push({ tone: TONE[n.tone], text });
  }
  const takes = new Map<string, string>();
  for (const o of out.options ?? []) {
    const take = clean(o.take, 180);
    if (take && numbersCheck(take, allowed).ok) takes.set(o.id, take);
    else dropped++;
  }
  const options = rules.options.map((o) => (takes.has(o.id) ? { ...o, take: takes.get(o.id)! } : o));
  const summaryRaw = clean(out.summary, 200);
  const summaryOk = !!summaryRaw && numbersCheck(summaryRaw, allowed).ok;
  if (summaryRaw && !summaryOk) dropped++;
  const aiUsed = notes.length >= 2 || takes.size > 0;
  return {
    source: aiUsed ? "ai" : "rules",
    notes: notes.length >= 2 ? notes.slice(0, 4) : rules.notes,
    options,
    summary: summaryOk ? summaryRaw : null,
    dropped,
    ...(aiUsed ? {} : { reason: "ai output failed checks" }),
  };
}

export type CoachCaller = (facts: unknown) => Promise<{ output: CoachAi | null; refused: boolean }>;

export async function coach(inp: TradeInput, c: Trade, caller: CoachCaller | null): Promise<Coach & { facts: unknown }> {
  const m = inp.m;
  const options = tradeOptions(inp);
  const notes = lineNotes(c, m);
  const facts = coachFacts(c, m, options);
  const rules: Coach = { source: "rules", notes, options, summary: null, dropped: 0 };
  if (!caller) return { ...rules, reason: "ai not configured", facts };
  try {
    const { output, refused } = await caller(facts);
    if (!output) return { ...rules, reason: refused ? "declined" : "unreadable output", facts };
    return { ...validateCoach(output, facts, { notes, options }), facts };
  } catch (e) {
    console.error("coach failed", e);
    return { ...rules, reason: "ai unavailable", facts };
  }
}
