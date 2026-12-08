/* Server-side checks on a live order before we build anything. Pure, so it is unit-tested. */
import { JUPITER, LIVE_MAX_COLLATERAL, onVenue, type VenueParams } from "@easyperp/core";

export const LIVE_LIMITS = {
  minCollateral: JUPITER.minCollateral,
  /** Hackathon safety cap on collateral per order (USD). */
  maxCollateral: LIVE_MAX_COLLATERAL,
  minLev: 1.1,
  maxLev: 100,
  maxTimedExitH: 384,
  /** A dip entry must be at least this far from the price (else just enter now) and at most this far. */
  minDip: 0.001,
  maxDip: 0.3,
  /** How long a dip entry may wait (seconds). */
  minWaitSec: 300,
  maxWaitSec: 384 * 3600,
};

export interface OrderBody {
  idemKey: string;
  sym: string;
  dir: "up" | "down";
  collUsd: number;
  sizeUsd: number;
  stop: number;
  target: number;
  timedExitH?: number | null;
  entryMode?: "now" | "dip";
  /** Dip entries: the price to enter at, and how long to wait for it. */
  entry?: number;
  waitSec?: number;
  /** Extra targets before the final one (prices). */
  targets?: number[];
}

export type Valid =
  | {
      ok: true;
      order: Required<Omit<OrderBody, "timedExitH" | "entryMode" | "targets" | "entry" | "waitSec">> & {
        timedExitH: number | null;
        targets: number[];
        /** Set for a dip entry: enter when the price reaches `entry`, waiting at most `waitSec`. */
        dip: { entry: number; waitSec: number } | null;
      };
    }
  | { ok: false; error: string };

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/** `V` sets the venue's minimum collateral, leverage and margin (Jupiter unless given). */
export function validateOrder(b: Partial<OrderBody>, price: number, V: VenueParams = JUPITER): Valid {
  if (!b.idemKey || !/^EP-[A-Z0-9]{4,16}$/.test(b.idemKey)) return { ok: false, error: "idempotency key required (EP-XXXXXX)" };
  if (!b.sym || !["SOL", "ETH", "BTC"].includes(b.sym)) return { ok: false, error: "unknown market" };
  if (b.dir !== "up" && b.dir !== "down") return { ok: false, error: "direction must be up or down" };
  if (![b.collUsd, b.sizeUsd, b.stop, b.target].every(num))
    return { ok: false, error: "collateral, size, stop and target are required numbers" };
  const coll = b.collUsd!,
    size = b.sizeUsd!,
    stop = b.stop!,
    target = b.target!;
  if (!(price > 0)) return { ok: false, error: "no live price" };
  const long = b.dir === "up";
  // A dip entry is checked against the price it will enter at, not today's price.
  let dip: { entry: number; waitSec: number } | null = null;
  if (b.entryMode === "dip") {
    const e = b.entry;
    if (!num(e)) return { ok: false, error: "a dip entry needs an entry price" };
    const away = (long ? price - e! : e! - price) / price;
    if (away < LIVE_LIMITS.minDip) return { ok: false, error: "the price is already at your dip; enter now instead" };
    if (away > LIVE_LIMITS.maxDip) return { ok: false, error: "the dip is too far from the price; redraw closer" };
    const w = b.waitSec ?? 24 * 3600;
    if (!num(w) || w < LIVE_LIMITS.minWaitSec || w > LIVE_LIMITS.maxWaitSec)
      return { ok: false, error: "a dip entry can wait between 5 minutes and 16 days" };
    dip = { entry: e!, waitSec: Math.round(w) };
  }
  const ref = dip?.entry ?? price;
  const mv = onVenue(V, { sym: b.sym, carry: 0, cap: 0 });
  const minColl = V.id === JUPITER.id ? LIVE_LIMITS.minCollateral : V.minCollateral;
  const maxLev = Math.min(LIVE_LIMITS.maxLev, mv.maxLev);
  if (coll < minColl) return { ok: false, error: `collateral must be at least $${minColl}` };
  if (coll > LIVE_LIMITS.maxCollateral)
    return { ok: false, error: `collateral is capped at $${LIVE_LIMITS.maxCollateral} for now` };
  const lev = size / coll;
  if (lev < LIVE_LIMITS.minLev || lev > maxLev)
    return { ok: false, error: `leverage must be between ${LIVE_LIMITS.minLev}× and ${maxLev}× on ${V.label}` };
  // Jupiter rejects triggers on the wrong side of the price at entry (TriggerPriceSlippage).
  if (long ? !(stop < ref * 0.999) : !(stop > ref * 1.001))
    return { ok: false, error: "the price is already past your planned exit; redraw or widen it" };
  if (long ? !(target > ref * 1.001) : !(target < ref * 0.999))
    return { ok: false, error: "the price is already past your target; redraw" };
  const liq = ref * (1 - (long ? 1 : -1) * (1 / lev - mv.mmr));
  if (long ? stop <= liq : stop >= liq) return { ok: false, error: "your exit is beyond the forced-close price; lower leverage" };
  const th = b.timedExitH ?? null;
  if (th !== null && (!num(th) || th <= 0 || th > LIVE_LIMITS.maxTimedExitH))
    return { ok: false, error: "time exit must be within 16 days" };
  // Extra targets: up to 3, strictly between the live price and the final target, each closing an equal share.
  const raw = b.targets ?? [];
  if (!Array.isArray(raw) || raw.length > 3 || !raw.every(num)) return { ok: false, error: "up to 3 extra targets" };
  const g = long ? 1 : -1;
  if (raw.some((t) => !(g * (t - ref) > ref * 0.001 && g * (t - target) < 0)))
    return { ok: false, error: "each extra target must be between the price and your last target" };
  const targets = [...new Set(raw)].sort((a, b) => g * (a - b));
  // Each partial closes size/(n+1); Jupiter needs every part to be worth closing.
  if (targets.length && size / (targets.length + 1) < 10)
    return { ok: false, error: "the position is too small to split across these targets" };
  return {
    ok: true,
    order: {
      idemKey: b.idemKey,
      sym: b.sym,
      dir: b.dir,
      collUsd: coll,
      sizeUsd: size,
      stop,
      target,
      timedExitH: th,
      targets,
      dip,
    },
  };
}
