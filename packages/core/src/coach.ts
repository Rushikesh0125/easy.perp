/* Trade coach: reads the drawn line, builds alternative versions of the same trade and compares them on
   the same numbers. Pure and deterministic, so the app works without AI; the API can ask Claude to reword
   the text, and every number Claude writes is checked against these facts. */
import { calc, typicalMove } from "./calc";
import { money } from "./format";
import type { EntryMode, ExitMode, Market, Pt, Trade, TradeInput } from "./types";
import { isTrade } from "./types";

export type OptionId = "current" | "dip" | "wide" | "room" | "lowlev" | "half";

/** What applying an option changes in the trade input. */
export interface OptionPatch {
  entryMode?: EntryMode;
  exitMode?: ExitMode;
  lev?: number;
  stopPrice?: number | null;
  targets?: number[];
}

export interface OptionStats {
  gain: number;
  loss: number;
  /** Gain at target ÷ loss at exit. */
  rr: number;
  coll: number;
  size: number;
  lev: number;
  costs: number;
  entry: number;
  exit: number;
  /** Distance to the planned exit, % of entry. */
  exitPct: number;
  /** Exit distance in typical moves over the trade's time (below ~0.6 normal swings can hit it). */
  exitInMoves: number;
  /** Distance to the forced close, % of entry. */
  forcedPct: number;
  /** Entry waits for the drawn dip (may never fill). */
  waits: boolean;
  /** Share of the position closed before the final target. */
  earlyShare: number;
  /** Each target's distance in the trade's favour (% of entry) and the share it closes. */
  targetPcts: { pct: number; share: number }[];
}

export type OptionTag = "best-rr" | "most-room" | "least-collateral" | "safest-forced";

export interface TradeOption {
  id: OptionId;
  title: string;
  patch: OptionPatch;
  stats: OptionStats;
  tags: OptionTag[];
  /** One plain line on the trade-off (rule-based; the API may replace it with Claude's wording). */
  take: string;
  /** Problems that make this option weak (exit past forced close, under the minimum collateral). */
  warn: string | null;
}

export const TAG_LABEL: Record<OptionTag, string> = {
  "best-rr": "Best reward/risk",
  "most-room": "Most room",
  "least-collateral": "Least collateral",
  "safest-forced": "Furthest forced close",
};

const pctOf = (a: number, b: number) => (Math.abs(a - b) / b) * 100;
const r1 = (v: number) => Math.round(v * 10) / 10;

export function optionStats(c: Trade, m: Market): OptionStats {
  const typ = typicalMove(m.vol4h, c.tEnd);
  const extra = c.targets.slice(0, -1).reduce((a, t) => a + t.share, 0);
  return {
    gain: Math.max(0, c.net),
    loss: c.loss,
    rr: c.loss > 0 ? Math.max(0, c.net) / c.loss : 0,
    coll: c.coll,
    size: c.E,
    lev: c.lev,
    costs: c.fees + Math.max(0, c.carry),
    entry: c.entry,
    exit: c.stop,
    exitPct: c.stopDist * 100,
    exitInMoves: typ > 0 ? c.stopDist / typ : 0,
    forcedPct: pctOf(c.liq, c.entry),
    waits: c.entryMode === "dip",
    earlyShare: extra,
    targetPcts: c.targets.map((t) => ({ pct: (c.g * (t.p - c.entry) * 100) / c.entry, share: t.share })),
  };
}

function warnOf(c: Trade): string | null {
  if (c.exitPastForced) return "The forced close comes before the exit.";
  if (c.belowMin) return "Collateral is under the $10 minimum.";
  return null;
}

/** Rule-based one-liner for an option, relative to the current setup. */
function takeOf(id: OptionId, s: OptionStats, base: OptionStats, m: Market): string {
  const dp = m.dp;
  const d = (v: number) => money(v, 0);
  switch (id) {
    case "current":
      return s.exitInMoves < 0.6
        ? `Your exit is ${r1(s.exitPct)}% away, inside normal swings for this time, so noise can close it.`
        : `Gain ${d(s.gain)} at target against ${d(s.loss)} at the exit, ${r1(s.rr)}× reward to risk.`;
    case "dip":
      return `Enters at $${s.entry.toFixed(dp)} only if the price dips there, for ${r1(s.rr)}× reward to risk. It may never fill.`;
    case "wide":
      return `Exit goes below your drawn dip, so the dip you expect can't close the trade. Smaller position: ${d(s.size)}.`;
    case "room":
      // Sizing keeps the loss near the budget by shrinking the position, unless a cap already limits it.
      return s.size < base.size * 0.99
        ? `Exit ${r1(s.exitPct)}% away instead of ${r1(base.exitPct)}%. Harder for noise to hit, with a smaller ${d(s.size)} position.`
        : `Exit ${r1(s.exitPct)}% away instead of ${r1(base.exitPct)}%. Harder for noise to hit, but the loss at exit rises to ${d(s.loss)}.`;
    case "lowlev":
      // With enough balance leverage changes only collateral; when the balance caps it, the position shrinks too.
      return Math.abs(s.size - base.size) > 0.01 * base.size
        ? `Your balance caps collateral at ${d(s.coll)}, so the position shrinks to ${d(s.size)}. Forced close moves to ${r1(s.forcedPct)}% away.`
        : `Same gain and loss, more collateral (${d(s.coll)}), and the forced close moves to ${r1(s.forcedPct)}% away.`;
    case "half":
      return `Closes half at the midpoint to lock some gain, so the full target pays ${d(s.gain)} instead of ${d(base.gain)}.`;
  }
}

const TITLE: Record<OptionId, string> = {
  current: "Your setup",
  dip: "Wait for the dip",
  wide: "Exit below the dip",
  room: "More room",
  lowlev: "Lower leverage",
  half: "Take half early",
};

/** The current setup plus up to four alternatives that change one thing each. */
export function tradeOptions(inp: TradeInput): TradeOption[] {
  const c0 = calc(inp);
  if (!isTrade(c0)) return [];
  const m = inp.m;
  const g = c0.g;
  const cands: { id: OptionId; patch: OptionPatch }[] = [{ id: "current", patch: {} }];
  if (c0.dip && c0.entryMode !== "dip" && !inp.noDip)
    cands.push({ id: "dip", patch: { entryMode: "dip", exitMode: "tight", stopPrice: null } });
  if (c0.dip && c0.conflict && c0.exitMode !== "wide")
    cands.push({ id: "wide", patch: { exitMode: "wide", entryMode: "now", stopPrice: null } });
  const typ = typicalMove(m.vol4h, c0.tEnd);
  if (!c0.conflict) {
    // Room: at least one typical move, and 1.5× the current distance.
    const dist = Math.max(c0.stopDist * 1.5, typ);
    const stop = c0.entry * (1 - g * dist);
    if (g * (stop - c0.liq) > 0 && dist < 0.5) cands.push({ id: "room", patch: { stopPrice: stop } });
  }
  if (c0.lev > 3) cands.push({ id: "lowlev", patch: { lev: 3 } });
  if (c0.targets.length === 1) {
    const mid = c0.entry + (c0.target - c0.entry) / 2;
    cands.push({ id: "half", patch: { targets: [mid] } });
  }

  const base = optionStats(c0, m);
  const out: TradeOption[] = [];
  for (const k of cands) {
    const c = k.id === "current" ? c0 : calc({ ...inp, ...k.patch });
    if (!isTrade(c)) continue;
    const st = optionStats(c, m);
    out.push({
      id: k.id,
      title: TITLE[k.id],
      patch: k.patch,
      stats: st,
      tags: [],
      take: takeOf(k.id, st, base, m),
      warn: warnOf(c),
    });
  }
  tagOptions(out);
  return out.slice(0, 5);
}

/** Marks the leader on each axis (only when there is a real difference). */
function tagOptions(opts: TradeOption[]) {
  const ok = opts.filter((o) => !o.warn);
  const lead = (tag: OptionTag, val: (s: OptionStats) => number, hi: boolean, minGap: number) => {
    if (ok.length < 2) return;
    const sorted = [...ok].sort((a, b) => (hi ? val(b.stats) - val(a.stats) : val(a.stats) - val(b.stats)));
    const [a, b] = sorted;
    if (Math.abs(val(a!.stats) - val(b!.stats)) >= minGap * Math.max(1e-9, Math.abs(val(b!.stats)))) a!.tags.push(tag);
  };
  lead("best-rr", (s) => s.rr, true, 0.05);
  lead("most-room", (s) => s.exitInMoves, true, 0.1);
  lead("least-collateral", (s) => s.coll, false, 0.1);
  lead("safest-forced", (s) => s.forcedPct, true, 0.2);
}

export interface LineNote {
  /** g = in your favour, r = against you, n = neutral fact. */
  tone: "g" | "r" | "n";
  text: string;
  /** A real problem with the setup (not just a fact against you); shown first and in red. */
  strong?: boolean;
}

/** What the drawn line asks of the market, in plain words, from history and volatility. */
export function lineNotes(c: Trade, m: Market): LineNote[] {
  const notes: LineNote[] = [];
  const up = c.g > 0;
  const typ = typicalMove(m.vol4h, c.tEnd);
  const move = Math.abs(c.target - c.entry) / c.entry;
  const ratio = typ > 0 ? move / typ : 0;
  const hrs = c.tEnd < 1 ? `${Math.round(c.tEnd * 60)}m` : `${r1(c.tEnd)}h`;
  if (ratio > 1.5)
    notes.push({
      tone: "r",
      text: `Your target needs ${r1(ratio)}× the usual move for ${hrs} (${r1(move * 100)}% vs ${r1(typ * 100)}%).`,
    });
  else if (ratio < 0.5)
    notes.push({ tone: "r", text: `Small target: ${r1(move * 100)}% in ${hrs}, so costs take a bigger share of the gain.` });
  else
    notes.push({
      tone: "g",
      text: `Your target is a normal-sized move for ${hrs}: ${r1(move * 100)}% vs a typical ${r1(typ * 100)}%.`,
    });

  const last12 = m.hist.filter((q: Pt) => q.t >= -12);
  if (last12.length > 2) {
    const hi = Math.max(...last12.map((q) => q.p));
    const lo = Math.min(...last12.map((q) => q.p));
    if (up && c.target > hi)
      notes.push({ tone: "r", text: `The target is above the 12h high ($${hi.toFixed(m.dp)}), so it needs a breakout.` });
    if (!up && c.target < lo)
      notes.push({ tone: "r", text: `The target is below the 12h low ($${lo.toFixed(m.dp)}), so it needs a breakdown.` });
    if (c.dip) {
      const edge = up ? lo : hi;
      const gap = pctOf(c.dip.p, edge);
      if (gap < 0.4)
        notes.push({
          tone: "g",
          text: `Your drawn dip sits near the 12h ${up ? "low" : "high"} ($${edge.toFixed(m.dp)}), a level price already reacted to.`,
        });
    }
    const at4 = nearest(m.hist, -4);
    if (at4) {
      const tr = ((m.price - at4.p) / at4.p) * 100;
      if (Math.abs(tr) >= 0.3)
        notes.push({
          tone: tr > 0 === up ? "g" : "r",
          text: `${(tr > 0) === up ? "With" : "Against"} the last 4h, which moved ${tr > 0 ? "+" : "−"}${r1(Math.abs(tr))}%.`,
        });
    }
  }
  if (c.conflict)
    notes.unshift({
      tone: "r",
      strong: true,
      text: "Your line dips through the exit, so the dip you drew would close the trade at a loss.",
    });
  return notes.slice(0, 4);
}

function nearest(h: Pt[], t: number) {
  let best: Pt | null = null;
  for (const q of h) if (!best || Math.abs(q.t - t) < Math.abs(best.t - t)) best = q;
  return best;
}
