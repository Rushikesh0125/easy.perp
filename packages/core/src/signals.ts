import { fmtDur, money } from "./format";
import type { Market, Trade, VenueParams } from "./types";
import { onVenue } from "./venue";

export interface Signal {
  /** g supports the drawn trade, r challenges it. */
  t: "g" | "r";
  /** Strength 1–5. */
  l: 1 | 2 | 3 | 4 | 5;
  h: string;
  tip: string;
}

/** Rule-based analysis signals, derived from the same numbers as the trade. AI may later rewrite labels. */
export function signals(c: Trade, m: Market, V: VenueParams): Signal[] {
  const up = c.g > 0;
  const typ = m.vol4h * Math.sqrt(c.tEnd / 4);
  const inside = c.stopDist < typ;
  const costs = c.fees + Math.max(0, c.carry);
  const costR = c.gross > 0 ? costs / c.gross : 1;
  const pool = V.carryKind === "borrow";
  const cap = onVenue(V, m).cap;
  const crowd: Signal = pool
    ? {
        t: "r",
        l: 2,
        h: up ? "Longs crowded" : "Shorts crowded",
        tip: "Many traders already hold this side, so the hourly borrow fee is higher than usual.",
      }
    : {
        t: "r",
        l: 2,
        h: up ? "Longs crowded" : "Squeeze risk",
        tip: up
          ? "Funding is positive: longs pay shorts, so many traders already hold this view."
          : "Shorts get paid funding, but a crowded short can squeeze upward fast.",
      };
  const depth: Signal = pool
    ? {
        t: "g",
        l: 3,
        h: "Pool has room",
        tip: `The pool can take about ${money(cap, 0)} on this side with small price impact (simulated).`,
      }
    : {
        t: "g",
        l: 3,
        h: "Book fills this size",
        tip: `About ${money(cap, 0)} can fill within 0.15% on ${V.label}'s book (estimate).`,
      };
  return [
    {
      t: "g",
      l: c.dip ? 4 : 3,
      h: up ? "Support held earlier" : "Resistance held",
      tip: `${m.name} bounced near this level earlier today${c.dip ? ", close to the dip you drew" : ""}.`,
    },
    crowd,
    {
      t: inside ? "r" : "g",
      l: inside ? 4 : 3,
      h: inside ? "Exit inside normal swings" : "Exit clears normal swings",
      tip: `Typical ${fmtDur(c.tEnd)} move: ±${(typ * 100).toFixed(1)}%. Your exit is ${(c.stopDist * 100).toFixed(1)}% away.`,
    },
    {
      t: costR < 0.05 ? "g" : "r",
      l: costR < 0.05 ? 4 : 3,
      h: costR < 0.05 ? `Costs ${Math.max(1, Math.round(costR * 100))}% of gain` : "Costs eat the gain",
      tip: `Fees and ${V.carryLabel.toLowerCase()} take about ${money(costs)} of the estimated gain.`,
    },
    depth,
  ];
}

/** Share of signal strength that supports the drawn trade (0–1) plus a short label. */
export function signalBalance(sig: Signal[]) {
  const gs = sig.filter((s) => s.t === "g").reduce((a, s) => a + s.l, 0);
  const rs = sig.filter((s) => s.t === "r").reduce((a, s) => a + s.l, 0);
  const label = gs > rs * 1.4 ? "Mostly supports you" : rs > gs * 1.4 ? "Mostly against you" : "Mixed signals";
  return { share: gs / (gs + rs || 1), label };
}
