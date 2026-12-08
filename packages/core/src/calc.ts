import type { CalcResult, Overrides, Pt, Trade, TradeInput } from "./types";
import { onVenue } from "./venue";

/** Minimum move (fraction of price) for a drawing to count as a trade. */
export const MIN_MOVE = 0.002;
/** A drawn counter-move deeper than this (fraction of price) counts as a dip or bounce (at a 4h horizon). */
export const DIP_MIN = 0.006;

/** Typical move over `hours` for a market whose typical 4h move is vol4h. */
export const typicalMove = (vol4h: number, hours: number) => vol4h * Math.sqrt(Math.max(hours, 1 / 60) / 4);

/** Distances that scale with the drawn trade's time (they equal the 4h constants at 4h for SOL and ETH). */
export function horizonDistances(vol4h: number, hours: number) {
  const typ = typicalMove(vol4h, hours);
  return {
    dipMin: Math.max(0.0025, Math.min(DIP_MIN, 0.36 * typ)),
    tight: Math.max(0.003, 0.8 * typ),
    wideBuffer: Math.max(0.002, Math.min(0.009, 0.4 * typ)),
  };
}

/**
 * Core sizing. Exposure is sized so closing at the planned exit loses about the risk budget, costs
 * included: E = risk / (stop distance + fees + impact + carry). Leverage only changes collateral and the
 * forced-close price, never gain or loss for the same price move.
 */
export function calc(inp: TradeInput, ov: Overrides = {}): CalcResult {
  const m = inp.m;
  const V = inp.venue;
  const now = m.price;
  let dir: "up" | "down";
  let target: number;
  let tEnd: number;
  let dip: Pt | null = null;
  let path: Pt[];
  if (inp.mode === "draw") {
    if (!inp.path || inp.path.length < 2) return null;
    path = inp.path;
    const end = path[path.length - 1]!;
    target = end.p;
    tEnd = end.t;
    dir = target >= now ? "up" : "down";
    const g = dir === "up" ? 1 : -1;
    let ex = path[0]!;
    for (const q of path) if (q.t < end.t && g * (q.p - ex.p) < 0) ex = q;
    if ((g * (now - ex.p)) / now > horizonDistances(m.vol4h, tEnd).dipMin) dip = ex;
    if (Math.abs(target - now) / now < MIN_MOVE) return { tooFlat: true };
  } else {
    dir = inp.dir ?? "up";
    tEnd = inp.horizon ?? 4;
    const g = dir === "up" ? 1 : -1;
    target = now * (1 + g * (m.vol4h / 2) * Math.sqrt(tEnd) * 1.2);
    path = [
      { t: 0, p: now },
      { t: tEnd, p: target },
    ];
  }
  const g: 1 | -1 = dir === "up" ? 1 : -1;
  const em = ov.entryMode ?? inp.entryMode;
  const xm = ov.exitMode ?? inp.exitMode;
  const lev = ov.lev ?? inp.lev;
  const budget = ov.budget ?? inp.budget;
  const entryMode = dip && em === "dip" && !inp.noDip ? "dip" : "now";
  const exitMode = dip && xm === "wide" && entryMode === "now" ? "wide" : "tight";
  const hd = horizonDistances(m.vol4h, tEnd);
  // "At the dip" enters at the low of the drawn line (the high, for a short), exactly where it was drawn.
  const entry = entryMode === "dip" ? dip!.p : now;
  const feeIn = entryMode === "dip" ? V.feeOpenLimit : V.feeOpen;
  // Exit distance scales with time: a 15-minute call gets a closer exit than a 1-day call.
  let stop = exitMode === "wide" ? dip!.p * (1 - g * hd.wideBuffer) : entry * (1 - g * hd.tight);
  // A planned exit set by the user replaces the suggested one (must be on the loss side of entry).
  let customExit = false;
  if (inp.stopPrice && Number.isFinite(inp.stopPrice)) {
    const sd = (g * (entry - inp.stopPrice)) / entry;
    if (sd >= 0.0005 && sd <= 0.5) {
      stop = inp.stopPrice;
      customExit = true;
    }
  }
  const stopDist = (g * (entry - stop)) / entry;
  let conflict: Trade["conflict"] = null;
  if (dip && entryMode === "now") {
    let a: number | null = null;
    let b = 0;
    for (const q of path)
      if (g * (q.p - stop) <= 0) {
        if (a === null) a = q.t;
        b = q.t;
      }
    if (a !== null) conflict = { a, b };
  }
  const risk = inp.mode === "updown" ? budget * (0.5 + (0.5 * (inp.conf ?? 70)) / 100) : budget;
  // Hourly carry as a cost fraction: borrow is always paid; funding is paid by longs when positive.
  const mv = onVenue(V, m);
  const carryRate = V.carryKind === "borrow" ? mv.carry : mv.carry * g;
  const denom = stopDist + feeIn + V.feeClose + V.impact + Math.max(0, carryRate) * tEnd;
  const sized = !!inp.size && inp.size > 0;
  let E = sized ? inp.size! * lev : risk / denom;
  let cap: Trade["cap"] = null;
  if (E > mv.cap) {
    E = mv.cap;
    cap = "vol";
  }
  const bal = inp.balance ?? Number.POSITIVE_INFINITY;
  if (E / lev > bal) {
    E = Math.max(0, bal * lev);
    cap = "bal";
  }
  const coll = E / lev;
  // Targets: extra ones strictly between entry and the final target, each closing an equal share.
  const extra = [
    ...new Set((inp.targets ?? []).filter((t) => Number.isFinite(t) && g * (t - entry) > 0 && g * (t - target) < 0)),
  ].sort((a, b) => g * (a - b));
  const share = 1 / (extra.length + 1);
  const targets = [...extra, target].map((p) => ({ p, share }));
  const gross = targets.reduce((a, t) => a + (E * t.share * g * (t.p - entry)) / entry, 0);
  const feeOpen = E * feeIn;
  const feeClose = E * V.feeClose;
  const fees = feeOpen + feeClose;
  const carry = E * carryRate * tEnd;
  const net = gross - fees - carry;
  const loss = E * stopDist + fees + Math.max(0, carry);
  const flat = -(fees + carry);
  const liq = entry * (1 - g * (1 / lev - mv.mmr));
  const exitPastForced = g * (stop - liq) <= 0;
  return {
    dir,
    g,
    target,
    tEnd,
    dip,
    path,
    entryMode,
    exitMode,
    entry,
    feeIn,
    stop,
    stopDist,
    conflict,
    risk,
    E,
    cap,
    sized,
    lev,
    coll,
    belowMin: coll < V.minCollateral,
    gross,
    feeOpen,
    feeClose,
    fees,
    carry,
    net,
    loss,
    flat,
    liq,
    budget,
    targets,
    customExit,
    exitPastForced,
  };
}
