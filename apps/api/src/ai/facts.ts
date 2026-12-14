/* The numbers Claude may talk about. Every one is computed here from core math and live market data;
   the model only words them. Pure, so it is unit-tested. */
import type { Market, Pt, Trade } from "@easyperp/core";

export type Facts = Record<string, number | string | boolean>;

const r = (v: number, dp = 2) => Math.round(v * 10 ** dp) / 10 ** dp;
const pct = (a: number, b: number) => r(((a - b) / b) * 100, 1);

export function buildFacts(c: Trade, m: Market): Facts {
  const up = c.g > 0;
  const hist = m.hist;
  const last12 = hist.filter((q) => q.t >= -12);
  const at4h = nearest(hist, -4);
  const typ = m.vol4h * Math.sqrt(c.tEnd / 4);
  const rr = c.loss > 0 ? Math.max(0, c.net) / c.loss : 0;
  const costs = c.fees + Math.max(0, c.carry);
  const f: Facts = {
    market: m.sym,
    direction: up ? "long (expects up)" : "short (expects down)",
    price: r(m.price, m.dp),
    entry: r(c.entry, m.dp),
    entry_kind: c.entryMode === "dip" ? "waits for the dip" : "market order now",
    target: r(c.target, m.dp),
    planned_exit: r(c.stop, m.dp),
    forced_close: r(c.liq, m.dp),
    exposure_usd: r(c.E, 0),
    collateral_usd: r(c.coll, 0),
    leverage_x: c.lev,
    gain_at_target_usd: r(c.net, 0),
    loss_at_exit_usd: r(c.loss, 0),
    costs_usd: r(costs, 2),
    costs_pct_of_gain: c.gross > 0 ? r((costs / c.gross) * 100, 0) : 100,
    reward_to_risk: r(rr, 1),
    horizon_hours: r(c.tEnd, 1),
    typical_move_pct_over_horizon: r(typ * 100, 1),
    exit_distance_pct: r(c.stopDist * 100, 1),
    target_distance_pct: r(Math.abs(pct(c.target, c.entry)), 1),
    change_24h_pct: m.chg,
    high_12h: r(Math.max(...last12.map((q) => q.p)), m.dp),
    low_12h: r(Math.min(...last12.map((q) => q.p)), m.dp),
    trend_4h_pct: at4h ? pct(m.price, at4h.p) : 0,
    exit_inside_drawn_dip: !!c.conflict,
  };
  if (c.dip) {
    f.drawn_dip_price = r(c.dip.p, m.dp);
    f.drawn_dip_depth_pct = r(Math.abs(pct(c.dip.p, m.price)), 1);
    const nearLow = Math.abs(pct(c.dip.p, f.low_12h as number));
    f.dip_vs_12h_low_pct = r(nearLow, 1);
  }
  return f;
}

function nearest(h: Pt[], t: number) {
  let best: Pt | null = null;
  for (const q of h) if (!best || Math.abs(q.t - t) < Math.abs(best.t - t)) best = q;
  return best;
}

/** Numbers the model is allowed to mention: every numeric fact (and its absolute value) plus window labels. */
export function allowedNumbers(f: Facts): number[] {
  const out = [12, 24, 4];
  for (const v of Object.values(f)) if (typeof v === "number" && Number.isFinite(v)) out.push(v, Math.abs(v));
  return out;
}

const NUM = /-?\$?\d[\d,]*(?:\.\d+)?/g;

/** A FACTS key copied into the text, such as reward_to_risk: snake_case words never belong in what users read. */
const FIELD_NAME = /\b[A-Za-z]+(?:_[A-Za-z0-9]+)+\b/g;

/** The line check: every number must trace to a fact, and no FACTS key name may appear in the text. */
export function numbersCheck(text: string, allowed: number[]): { ok: boolean; bad: string[] } {
  const bad: string[] = [...(text.match(FIELD_NAME) ?? [])];
  for (const raw of text.match(NUM) ?? []) {
    const x = Math.abs(Number(raw.replace(/[$,]/g, "")));
    if (!Number.isFinite(x)) continue;
    const ok = allowed.some((v) => {
      const a = Math.abs(v);
      return Math.abs(x - a) <= Math.max(0.006 * a, 0.051) || [0, 1, 2].some((dp) => r(a, dp) === x);
    });
    if (!ok) bad.push(raw);
  }
  return { ok: bad.length === 0, bad };
}
