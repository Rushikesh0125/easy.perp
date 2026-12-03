/* Server-side checks on a live order before we build anything. Pure, so it is unit-tested. */
import { JUPITER } from "@easyperp/core";

export const LIVE_LIMITS = {
  minCollateral: JUPITER.minCollateral,
  /** Hackathon safety cap on collateral per order (USD). */
  maxCollateral: 1000,
  minLev: 1.1,
  maxLev: 100,
  maxTimedExitH: 384,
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
  /** Extra targets before the final one (prices). */
  targets?: number[];
}

export type Valid =
  | {
      ok: true;
      order: Required<Omit<OrderBody, "timedExitH" | "entryMode" | "targets">> & { timedExitH: number | null; targets: number[] };
    }
  | { ok: false; error: string };

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

export function validateOrder(b: Partial<OrderBody>, price: number): Valid {
  if (!b.idemKey || !/^EP-[A-Z0-9]{4,16}$/.test(b.idemKey)) return { ok: false, error: "idempotency key required (EP-XXXXXX)" };
  if (!b.sym || !["SOL", "ETH", "BTC"].includes(b.sym)) return { ok: false, error: "unknown market" };
  if (b.dir !== "up" && b.dir !== "down") return { ok: false, error: "direction must be up or down" };
  if (b.entryMode === "dip") return { ok: false, error: "'Wait for dip' is not live yet; enter now instead" };
  if (![b.collUsd, b.sizeUsd, b.stop, b.target].every(num))
    return { ok: false, error: "collateral, size, stop and target are required numbers" };
  const coll = b.collUsd!,
    size = b.sizeUsd!,
    stop = b.stop!,
    target = b.target!;
  if (!(price > 0)) return { ok: false, error: "no live price" };
  if (coll < LIVE_LIMITS.minCollateral) return { ok: false, error: `collateral must be at least $${LIVE_LIMITS.minCollateral}` };
  if (coll > LIVE_LIMITS.maxCollateral)
    return { ok: false, error: `collateral is capped at $${LIVE_LIMITS.maxCollateral} for now` };
  const lev = size / coll;
  if (lev < LIVE_LIMITS.minLev || lev > LIVE_LIMITS.maxLev)
    return { ok: false, error: `leverage must be between ${LIVE_LIMITS.minLev}× and ${LIVE_LIMITS.maxLev}×` };
  const long = b.dir === "up";
  // Jupiter rejects triggers on the wrong side of the current price (TriggerPriceSlippage).
  if (long ? !(stop < price * 0.999) : !(stop > price * 1.001))
    return { ok: false, error: "the price is already past your planned exit; redraw or widen it" };
  if (long ? !(target > price * 1.001) : !(target < price * 0.999))
    return { ok: false, error: "the price is already past your target; redraw" };
  const liq = price * (1 - (long ? 1 : -1) * (1 / lev - JUPITER.mmr));
  if (long ? stop <= liq : stop >= liq) return { ok: false, error: "your exit is beyond the forced-close price; lower leverage" };
  const th = b.timedExitH ?? null;
  if (th !== null && (!num(th) || th <= 0 || th > LIVE_LIMITS.maxTimedExitH))
    return { ok: false, error: "time exit must be within 16 days" };
  // Extra targets: up to 3, strictly between the live price and the final target, each closing an equal share.
  const raw = b.targets ?? [];
  if (!Array.isArray(raw) || raw.length > 3 || !raw.every(num)) return { ok: false, error: "up to 3 extra targets" };
  const g = long ? 1 : -1;
  if (raw.some((t) => !(g * (t - price) > price * 0.001 && g * (t - target) < 0)))
    return { ok: false, error: "each extra target must be between the price and your last target" };
  const targets = [...new Set(raw)].sort((a, b) => g * (a - b));
  // Each partial closes size/(n+1); Jupiter needs every part to be worth closing.
  if (targets.length && size / (targets.length + 1) < 10)
    return { ok: false, error: "the position is too small to split across these targets" };
  return {
    ok: true,
    order: { idemKey: b.idemKey, sym: b.sym, dir: b.dir, collUsd: coll, sizeUsd: size, stop, target, timedExitH: th, targets },
  };
}
