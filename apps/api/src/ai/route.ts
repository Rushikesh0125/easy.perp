/* POST /api/explain: recomputes the trade from live market data with core math, then asks Claude to word it.
   Cached per trade (rounded facts) for 10 minutes; per-IP hourly cap on uncached calls. */
import {
  calc,
  changePct,
  isTrade,
  JUPITER,
  MARKETS,
  type Market,
  type Pt,
  type Trade,
  type TradeInput,
  toHist,
  vol4hFrom,
} from "@easyperp/core";
import { Hono } from "hono";
import type { Env } from "../env";
import { getPrices, sha256hex } from "../live/chain";
import { cachedCandles } from "../market/feed";
import { COACH_SCHEMA, COACH_SYSTEM, type CoachAi, coach } from "./coach";
import { claudeCaller, explain, jsonCaller } from "./explain";
import { buildFacts } from "./facts";
import { IND_SCHEMA, IND_SYSTEM, type IndAi, indText, loadIndicator, parseIndReq } from "./indicator";

export const ai = new Hono<{ Bindings: Env }>();

/** Live market (real history and price) for the facts; falls back to the built-in market. */
async function liveMarket(env: Env, sym: string): Promise<Market> {
  const base = MARKETS[sym]!;
  try {
    const [candles, prices] = await Promise.all([cachedCandles(sym), getPrices(env)]);
    const price = prices[sym as "SOL"];
    if (!(price > 0) || !candles.length) return base;
    return {
      ...base,
      price,
      hist: toHist(candles, Math.floor(Date.now() / 1000), price),
      chg: changePct(candles, price),
      vol4h: vol4hFrom(candles, base.vol4h),
    };
  } catch {
    return base;
  }
}

type Body = Omit<TradeInput, "m" | "venue"> & { sym: string; clientPrice?: number };

/** Rebuilds the user's trade from the request at the live price, with the same limits as the app. */
async function tradeFrom(env: Env, b: Body | null): Promise<{ m: Market; inp: TradeInput; trade: Trade } | string> {
  if (!b || !MARKETS[b.sym]) return "unknown market";
  const m = await liveMarket(env, b.sym);
  // The user drew on their chart's price; keep the drawing's shape at the live price.
  const k = b.clientPrice && b.clientPrice > 0 ? m.price / b.clientPrice : 1;
  const path: Pt[] | undefined = Array.isArray(b.path)
    ? b.path.slice(0, 400).map((q) => ({ t: Number(q.t), p: Number(q.p) * k }))
    : undefined;
  const lev = [3, 5, 10].includes(Number(b.lev)) ? Number(b.lev) : 5;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v * k : null);
  const inp: TradeInput = {
    m,
    venue: JUPITER,
    mode: b.mode === "updown" ? "updown" : "draw",
    path,
    dir: b.dir === "down" ? "down" : "up",
    horizon: Number(b.horizon) || 4,
    conf: Number(b.conf) || 70,
    budget: Math.min(1000, Math.max(1, Number(b.budget) || 50)),
    // Collateral the user put in: the trade is sized from it, and the loss from their exit.
    size: typeof b.size === "number" && Number.isFinite(b.size) && b.size > 0 ? Math.min(b.size, 1e6) : undefined,
    entryMode: b.entryMode === "dip" ? "dip" : "now",
    exitMode: b.exitMode === "wide" ? "wide" : "tight",
    lev,
    balance: typeof b.balance === "number" && b.balance > 0 ? b.balance : undefined,
    stopPrice: num(b.stopPrice),
    targets: Array.isArray(b.targets)
      ? b.targets
          .slice(0, 3)
          .map(num)
          .filter((v): v is number => v !== null)
      : null,
  };
  const trade = calc(inp);
  if (!isTrade(trade)) return "no trade to explain";
  return { m, inp, trade };
}

const edge = () => (typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null);
const cacheKey = async (kind: string, facts: unknown) =>
  new Request(`https://cache.easyperp/${kind}/${await sha256hex(new TextEncoder().encode(JSON.stringify(facts)))}`);

/** Per-IP hourly cap on uncached AI calls (shared by explain and coach). */
async function underLimit(env: Env, ip: string): Promise<boolean> {
  const hour = Math.floor(Date.now() / 3_600_000);
  const row = await env.DB.prepare(
    "INSERT INTO ai_calls (ip, hour, n) VALUES (?, ?, 1) ON CONFLICT(ip, hour) DO UPDATE SET n = n + 1 RETURNING n",
  )
    .bind(ip, hour)
    .first<{ n: number }>();
  return (row?.n ?? 0) <= Number(env.AI_HOURLY_LIMIT ?? 60);
}

ai.post("/explain", async (c) => {
  const t = await tradeFrom(c.env, await c.req.json<Body>().catch(() => null));
  if (typeof t === "string") return c.json({ error: t }, t === "unknown market" ? 400 : 422);
  const { m, trade } = t;

  // Cache on the facts (what the model sees), so identical previews share one answer.
  const key = await cacheKey("explain", buildFacts(trade, m));
  const cache = edge();
  const hit = await cache?.match(key);
  if (hit) return c.json({ ...(await hit.json<object>()), cached: true });

  let caller = c.env.ANTHROPIC_API_KEY ? claudeCaller(c.env, c.req.raw.signal) : null;
  if (caller && !(await underLimit(c.env, c.req.header("cf-connecting-ip") ?? "local"))) caller = null;
  const out = await explain(trade, m, caller);
  const body = {
    source: out.source,
    signals: out.signals,
    summary: out.summary,
    dropped: out.dropped,
    reason: out.reason,
    price: m.price,
  };
  if (out.source === "ai")
    await cache?.put(key, new Response(JSON.stringify(body), { headers: { "cache-control": "max-age=600" } }));
  return c.json(body);
});

/** POST /api/coach: notes on the drawn line plus alternative setups compared on the same numbers. */
ai.post("/coach", async (c) => {
  const t = await tradeFrom(c.env, await c.req.json<Body>().catch(() => null));
  if (typeof t === "string") return c.json({ error: t }, t === "unknown market" ? 400 : 422);
  const { m, inp, trade } = t;
  const rulesOnly = await coach(inp, trade, null);
  const key = await cacheKey("coach", rulesOnly.facts);
  const cache = edge();
  const hit = await cache?.match(key);
  if (hit) return c.json({ ...(await hit.json<object>()), cached: true });

  const coachCall = c.env.ANTHROPIC_API_KEY ? jsonCaller<CoachAi>(c.env, COACH_SYSTEM, COACH_SCHEMA, 3000, "coach") : null;
  let caller = coachCall ? (f: unknown) => coachCall(f, c.req.raw.signal) : null;
  if (caller && !(await underLimit(c.env, c.req.header("cf-connecting-ip") ?? "local"))) caller = null;
  const out = caller ? await coach(inp, trade, caller) : rulesOnly;
  const body = {
    source: out.source,
    notes: out.notes,
    options: out.options.map((o) => ({ id: o.id, take: o.take })),
    summary: out.summary,
    dropped: out.dropped,
    reason: out.reason,
    price: m.price,
  };
  if (out.source === "ai")
    await cache?.put(key, new Response(JSON.stringify(body), { headers: { "cache-control": "max-age=600" } }));
  return c.json(body);
});

/** POST /api/indicator: an indicator computed for the chart's candle size, read for the current regime, with
    chart marks and (when a trade is drawn) whether it agrees. Series and marks are always fresh; the wording is
    cached on the facts. Body: { sym, span, ind, trade? } where trade is the /explain body. */
ai.post("/indicator", async (c) => {
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  const q = parseIndReq(b);
  if (typeof q === "string" || !MARKETS[q.sym]) return c.json({ error: typeof q === "string" ? q : "unknown market" }, 400);
  const m = await liveMarket(c.env, q.sym);
  const x = await loadIndicator(q, m.price, m.dp).catch((e) => {
    console.error("indicator candles", e);
    return null;
  });
  if (!x) return c.json({ error: "not enough history" }, 503);
  const t = b?.trade ? await tradeFrom(c.env, b.trade as Body) : null;
  const trade = t && typeof t !== "string" ? { g: t.trade.g, horizonH: t.trade.tEnd } : null;

  const series = {
    kind: x.kind,
    label: x.label,
    candleH: x.candleH,
    settingsWhy: x.settingsWhy,
    pane: x.pane,
    lines: x.lines,
    bars: x.bars,
    fill: x.fill,
    levels: x.levels,
    range: x.range,
    marks: x.marks,
    regime: x.regime,
    dp: m.dp,
    base: x.base,
  };
  const rulesOnly = await indText(x, trade, null);
  const key = await cacheKey("indicator", rulesOnly.facts);
  const cache = edge();
  const hit = await cache?.match(key);
  if (hit) {
    // The short do/don't lines are always the rule text (also fills them in for older cache entries).
    const h = await hit.json<{ reading?: object }>();
    const reading = { ...rulesOnly.reading, ...h.reading, dont: rulesOnly.reading.dont, do: rulesOnly.reading.do };
    return c.json({ ...series, ...h, reading, cached: true });
  }

  const indCall = c.env.ANTHROPIC_API_KEY ? jsonCaller<IndAi>(c.env, IND_SYSTEM, IND_SCHEMA, 1500, "indicator") : null;
  let caller = indCall ? (f: unknown) => indCall(f, c.req.raw.signal) : null;
  if (caller && !(await underLimit(c.env, c.req.header("cf-connecting-ip") ?? "local"))) caller = null;
  const out = caller ? await indText(x, trade, caller) : rulesOnly;
  const text = {
    source: out.source,
    reading: out.reading,
    verdict: out.verdict,
    dropped: out.dropped,
    reason: out.reason,
    facts: out.facts,
  };
  if (out.source === "ai")
    await cache?.put(key, new Response(JSON.stringify(text), { headers: { "cache-control": "max-age=600" } }));
  return c.json({ ...series, ...text });
});
