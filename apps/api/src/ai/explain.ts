/* AI explanations for a trade preview: Claude writes short signal tiles and one "why" line from facts we
   compute. Output is structured JSON; any line with a number that isn't in the facts is dropped, and if too
   little survives we fall back to the rule-based signals. Claude never produces trade numbers. */
import Anthropic from "@anthropic-ai/sdk";
import { JUPITER, type Market, signals as ruleSignals, type Signal, type Trade } from "@easyperp/core";
import type { Env } from "../env";
import { allowedNumbers, buildFacts, type Facts, numbersCheck } from "./facts";

/* Haiku: these calls only word numbers we already computed (and every number is checked), so the small
   model does the job at a fraction of the price. Set AI_MODEL to use another. */
export const DEFAULT_MODEL = "claude-haiku-5-5";

export const SYSTEM = `You explain a crypto perpetual futures trade to a beginner inside a trading app.
You receive FACTS as JSON. Every number you write must appear in FACTS (you may round it the way it is shown); never compute new numbers, never invent prices, never forecast the price.
Return 3 to 5 signals and one summary.
- A signal is something in the facts that supports the trade ("support") or challenges it ("challenge"), with strength 1-5.
- label: at most 28 characters, plain words, no emoji, sentence case.
- tip: one sentence, at most 150 characters, explaining the label with one fact.
- summary: one sentence, at most 140 characters, on why the position is sized as it is or the main risk.
Cover at least one support and one challenge if the facts allow. Mention the drawn dip conflict when exit_inside_drawn_dip is true.
Do not give financial advice or tell the user what to do. Never write a FACTS key name such as reward_to_risk; say it in plain words, such as reward to risk.`;

export const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["signals", "summary"],
  properties: {
    signals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tone", "strength", "label", "tip"],
        properties: {
          tone: { type: "string", enum: ["support", "challenge"] },
          strength: { type: "integer", enum: [1, 2, 3, 4, 5] },
          label: { type: "string" },
          tip: { type: "string" },
        },
      },
    },
    summary: { type: "string" },
  },
} as const;

export interface AiOutput {
  signals: { tone: "support" | "challenge"; strength: number; label: string; tip: string }[];
  summary: string;
}

export interface Explanation {
  source: "ai" | "rules";
  signals: Signal[];
  summary: string | null;
  /** Lines dropped by the number check. */
  dropped: number;
  reason?: string;
}

/** Keeps only lines whose numbers are all facts; falls back to rules when fewer than 2 signals survive. */
export function validateOutput(out: AiOutput, facts: Facts, fallback: Signal[]): Explanation {
  const allowed = allowedNumbers(facts);
  let dropped = 0;
  const sigs: Signal[] = [];
  for (const s of out.signals ?? []) {
    const label = String(s.label ?? "")
      .trim()
      .slice(0, 40);
    const tip = String(s.tip ?? "")
      .trim()
      .slice(0, 200);
    const lvl = Math.round(Number(s.strength));
    if (!label || !tip || !(lvl >= 1 && lvl <= 5) || !(s.tone === "support" || s.tone === "challenge")) {
      dropped++;
      continue;
    }
    if (!numbersCheck(`${label} ${tip}`, allowed).ok) {
      dropped++;
      continue;
    }
    sigs.push({ t: s.tone === "support" ? "g" : "r", l: lvl as Signal["l"], h: label, tip });
  }
  const summaryRaw = String(out.summary ?? "")
    .trim()
    .slice(0, 200);
  const summaryOk = summaryRaw && numbersCheck(summaryRaw, allowed).ok;
  if (summaryRaw && !summaryOk) dropped++;
  if (sigs.length < 2) return { source: "rules", signals: fallback, summary: null, dropped, reason: "ai output failed checks" };
  return { source: "ai", signals: sigs.slice(0, 5), summary: summaryOk ? summaryRaw : null, dropped };
}

/** Pluggable so tests can run without the network. */
export type Caller = (facts: Facts) => Promise<{ output: AiOutput | null; refused: boolean }>;

/** A Claude call that returns JSON matching `schema` for the given facts. Shared by explain and coach. */
export function jsonCaller<T>(env: Env, system: string, schema: { [key: string]: unknown }, maxTokens = 2000, label = "explain") {
  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    // Optional Cloudflare AI Gateway (caching, logs, rate limits): https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/anthropic
    ...(env.AI_GATEWAY_URL ? { baseURL: env.AI_GATEWAY_URL } : {}),
    timeout: 12_000,
    maxRetries: 1,
  });
  const model = env.AI_MODEL || DEFAULT_MODEL;
  // Haiku has no server-side refusal fallback; the larger models fall back by refusal category.
  const fallback = !model.startsWith("claude-haiku");
  return async (facts: unknown, signal?: AbortSignal): Promise<{ output: T | null; refused: boolean }> => {
    const params = {
      model,
      max_tokens: maxTokens,
      output_config: { effort: "low" as const, format: { type: "json_schema" as const, schema } },
      system: [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const } }],
      messages: [
        {
          role: "user" as const,
          content: `FACTS:
${JSON.stringify(facts)}`,
        },
      ],
    };
    // A cancelled browser request cancels the model call too, so it isn't billed for an answer nobody reads.
    const res = fallback
      ? await client.beta.messages.create(
          { ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" },
          { signal },
        )
      : await client.messages.create(params, { signal });
    const u = res.usage;
    console.log(
      `ai ${label} ${res.model} in=${u.input_tokens} cache_read=${u.cache_read_input_tokens ?? 0} cache_write=${u.cache_creation_input_tokens ?? 0} out=${u.output_tokens} stop=${res.stop_reason}`,
    );
    if (res.stop_reason === "refusal") return { output: null, refused: true };
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    try {
      return { output: JSON.parse(text) as T, refused: false };
    } catch {
      return { output: null, refused: false };
    }
  };
}

export function claudeCaller(env: Env, signal?: AbortSignal): Caller {
  const call = jsonCaller<AiOutput>(env, SYSTEM, OUTPUT_SCHEMA);
  return (facts) => call(facts, signal);
}

export async function explain(c: Trade, m: Market, caller: Caller | null): Promise<Explanation & { facts: Facts }> {
  const facts = buildFacts(c, m);
  const fallback = ruleSignals(c, m, JUPITER);
  if (!caller) return { source: "rules", signals: fallback, summary: null, dropped: 0, reason: "ai not configured", facts };
  try {
    const { output, refused } = await caller(facts);
    if (!output)
      return {
        source: "rules",
        signals: fallback,
        summary: null,
        dropped: 0,
        reason: refused ? "declined" : "unreadable output",
        facts,
      };
    return { ...validateOutput(output, facts, fallback), facts };
  } catch (e) {
    console.error("explain failed", e);
    return { source: "rules", signals: fallback, summary: null, dropped: 0, reason: "ai unavailable", facts };
  }
}
