import type { Scenario } from "./markets";
import { seeded } from "./series";
import type { Pt, Trade, VenueParams } from "./types";

/** Simulated price path for an open demo position: follows the drawn path loosely, with noise. */
export function makeActual(entryPrice: number, path: Pt[], seed: number, follow = 0.95): Pt[] {
  const r = seeded(seed);
  const out: Pt[] = [{ t: 0, p: entryPrice }];
  let dev = 0;
  const end = path[path.length - 1]!;
  const pathAt = (t: number) => {
    if (t >= end.t) return end.p;
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i]!;
      const b = path[i + 1]!;
      if (t >= a.t && t <= b.t) return a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t);
    }
    return path[0]!.p;
  };
  for (let t = 1 / 30; t <= 8; t += 1 / 30) {
    dev = dev * 0.96 + (r() - 0.5) * entryPrice * 0.0016;
    out.push({ t: +t.toFixed(4), p: entryPrice + (pathAt(t) - path[0]!.p) * follow + dev });
  }
  return out;
}

/** Hourly carry rate the trader pays (negative = receives) for a side. */
export function carryRate(m: { sym?: string; carry: number }, g: 1 | -1, V: VenueParams) {
  const c = (m.sym ? V.bySym?.[m.sym]?.carry : undefined) ?? m.carry;
  return V.carryKind === "borrow" ? c : c * g;
}

export type ExitReason = "exit" | "target" | "manual" | "time" | "liq";

export interface SettleInput {
  g: 1 | -1;
  E: number;
  entryPrice: number;
  coll: number;
  feeOpen: number;
  /** Carry paid so far (positive = paid by trader). */
  carryPaid: number;
  /** Parts already closed at targets: price and share of the original position. */
  partials?: { p: number; share: number }[];
}

export interface Settlement {
  exit: number;
  reason: ExitReason;
  priceResult: number;
  feeOpen: number;
  feeClose: number;
  fees: number;
  carry: number;
  net: number;
  coll: number;
  returned: number;
}

/** Receipt reconciliation: price result − fees − carry = net; returned = collateral + net (floored at 0). */
export function settle(p: SettleInput, exitPrice: number, reason: ExitReason, V: VenueParams): Settlement {
  // Parts closed earlier at targets, then the rest at exitPrice. The close fee covers the whole size either way.
  const parts = p.partials ?? [];
  const rest = Math.max(0, 1 - parts.reduce((a, x) => a + x.share, 0));
  const priceResult =
    parts.reduce((a, x) => a + (p.E * x.share * p.g * (x.p - p.entryPrice)) / p.entryPrice, 0) +
    (p.E * rest * p.g * (exitPrice - p.entryPrice)) / p.entryPrice;
  const feeClose = p.E * V.feeClose;
  const fees = p.feeOpen + feeClose;
  const net = priceResult - fees - p.carryPaid;
  return {
    exit: exitPrice,
    reason,
    priceResult,
    feeOpen: p.feeOpen,
    feeClose,
    fees,
    carry: p.carryPaid,
    net,
    coll: p.coll,
    returned: Math.max(0, p.coll + net),
  };
}

export interface PracticeOutcome {
  filled: number | null;
  exitT?: number;
  exitP?: number;
  reason: "exit" | "target" | "time" | "nofill";
  gross?: number;
  fees?: number;
  carry?: number;
  net: number;
}

/** Play a trade against a scenario's known future. */
export function practiceOutcome(c: Trade, s: Scenario, V: VenueParams): PracticeOutcome {
  const A = s.actual;
  const g = c.g;
  let filled: number | null = c.entryMode === "now" ? 0 : null;
  let exitT: number | null = null;
  let exitP = 0;
  let reason: PracticeOutcome["reason"] = "time";
  for (const q of A) {
    if (filled === null) {
      if (g * (q.p - c.entry) <= 0) filled = q.t;
      continue;
    }
    if (q.t <= filled) continue;
    if (g * (q.p - c.stop) <= 0) {
      exitT = q.t;
      exitP = c.stop;
      reason = "exit";
      break;
    }
    if (g * (q.p - c.target) >= 0) {
      exitT = q.t;
      exitP = c.target;
      reason = "target";
      break;
    }
  }
  if (filled === null) return { filled: null, net: 0, reason: "nofill" };
  if (exitT === null) {
    const L = A[A.length - 1]!;
    exitT = L.t;
    exitP = L.p;
  }
  const gross = (c.E * g * (exitP - c.entry)) / c.entry;
  const fees = c.E * (c.feeIn + V.feeClose);
  const carry = c.E * carryRate(s, g, V) * (exitT - filled);
  return { filled, exitT, exitP, reason, gross, fees, carry, net: gross - fees - carry };
}
