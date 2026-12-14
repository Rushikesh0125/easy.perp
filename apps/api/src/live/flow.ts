/* Order and position state machines. Pure (chain access is injected) so they are unit-tested; the
   OrderWatch Durable Object runs them on alarms. */

export interface ChainView {
  sigStatus(sig: string): Promise<"pending" | "ok" | "err">;
  /** True while the PositionRequest account exists (the keeper closes it once executed). */
  requestPending(address: string): Promise<boolean>;
  position(address: string): Promise<{ size: number; entry: number; coll: number; pnl: number } | null>;
}

export interface OrderRow {
  state: "confirm" | "submitted" | "waiting" | "filled" | "failed";
  tx_sig: string | null;
  request_pda: string | null;
  position_pda: string | null;
  submitted_at: number | null;
  base_size: number | null;
}

/** confirmSec: the open must land by then. fillSec: after that the fill counts as slow (we keep watching; the money
 *  either becomes a position or goes back to the wallet). giveUpSec: stop watching an order that never resolved. */
export const TIMEOUTS = { confirmSec: 90, fillSec: 120, giveUpSec: 24 * 3600 };
export const RECHECK = { fast: 2000, slow: 10_000, verySlow: 60_000, position: 15000 };

export const ORDER_MESSAGES = {
  failed: "The order didn't go through, so nothing was opened. Your money is still in your wallet.",
  expired: "The order didn't reach the network in time, so nothing was opened. Your money is still in your wallet.",
  priceMoved: "The price moved before your order could fill, so it didn't open. Your money is back in your wallet.",
  unresolved:
    "We couldn't confirm this order. If it opened, it shows in Positions; if it didn't, the money goes back to your wallet on its own.",
};

export type OrderStep =
  | { state: "submitted" | "waiting"; recheckMs: number }
  | { state: "filled"; fill: { entry: number; size: number; coll: number }; recheckMs: null }
  | { state: "failed"; error: string; recheckMs: null };

export async function stepOrder(o: OrderRow, chain: ChainView, nowSec: number): Promise<OrderStep> {
  const age = nowSec - (o.submitted_at ?? nowSec);
  if (o.state === "submitted") {
    const st = await chain.sigStatus(o.tx_sig!);
    if (st === "err") return { state: "failed", error: ORDER_MESSAGES.failed, recheckMs: null };
    if (st === "pending")
      return age > TIMEOUTS.confirmSec
        ? { state: "failed", error: ORDER_MESSAGES.expired, recheckMs: null }
        : { state: "submitted", recheckMs: RECHECK.fast };
  }
  // Confirmed: wait for Jupiter to fill the request. It can take longer when the market is busy; giving up early would
  // leave a position we don't track if it fills later, so keep watching (less often) until it fills or is refunded.
  if (await chain.requestPending(o.request_pda!)) {
    if (age > TIMEOUTS.giveUpSec) return { state: "failed", error: ORDER_MESSAGES.unresolved, recheckMs: null };
    const recheckMs = age <= TIMEOUTS.fillSec ? RECHECK.fast : age <= 15 * 60 ? RECHECK.slow : RECHECK.verySlow;
    return { state: "waiting", recheckMs };
  }
  const pos = await chain.position(o.position_pda!);
  const base = o.base_size ?? 0;
  if (pos && pos.size > base + 0.5)
    return { state: "filled", fill: { entry: pos.entry, size: pos.size - base, coll: pos.coll }, recheckMs: null };
  return { state: "failed", error: ORDER_MESSAGES.priceMoved, recheckMs: null };
}

export interface PositionRow {
  state: "open" | "exit" | "closed";
  position_pda: string;
  base_pnl: number | null;
  timed_exit_at: number | null;
  needs: string | null;
  /** The close request we sent (Jupiter PositionRequest), when it was sent, and how many closes were tried. */
  close_request_pda?: string | null;
  close_submitted_at?: number | null;
  close_attempts?: number | null;
}

/** How far the price may move against a close before Jupiter's keeper refuses it. Exits should get out, so the
 *  limit starts wider than opens (1%) and widens on each retry after a close was refused. */
export const EXIT_SLIPPAGE = [0.02, 0.04, 0.07];
export const exitSlippage = (attempts: number | null | undefined) =>
  EXIT_SLIPPAGE[Math.min(attempts ?? 0, EXIT_SLIPPAGE.length - 1)]!;
/** Grace period after a close lands before we decide the keeper refused it. */
export const CLOSE_GRACE_SEC = 10;

export type PositionStep =
  | { closed: { pnl: number }; recheckMs: null }
  | { closed: null; needs: string | null; recheckMs: number; reopen?: string };

export async function stepPosition(p: PositionRow, chain: ChainView, nowSec: number): Promise<PositionStep> {
  const pos = await chain.position(p.position_pda);
  if (!pos || pos.size < 0.5) return { closed: { pnl: (pos?.pnl ?? 0) - (p.base_pnl ?? 0) }, recheckMs: null };
  // A close was sent but the position is still open. If the close request is gone, the keeper refused it (usually
  // the price moved past the limit) and refunded nothing because nothing closed: put the position back to "open"
  // so the user can close again, with a wider limit. Without this the position would say "closing" forever.
  if (p.state === "exit" && p.close_request_pda && p.close_submitted_at && nowSec - p.close_submitted_at > CLOSE_GRACE_SEC) {
    if (!(await chain.requestPending(p.close_request_pda))) {
      const next = exitSlippage(p.close_attempts);
      return {
        closed: null,
        needs: "close",
        recheckMs: RECHECK.position,
        reopen: `The price moved too fast and your close didn't go through. Your position is still open. Tap Close again: this time it allows a price move of up to ${Math.round(next * 100)}%.`,
      };
    }
  }
  // Without a session signer the server can't close on its own: ask the user to sign.
  const needs = p.timed_exit_at && nowSec >= p.timed_exit_at && p.state === "open" ? "close" : p.needs;
  return { closed: null, needs, recheckMs: p.state === "exit" ? RECHECK.fast : RECHECK.position };
}

/* ---------------- dip entries ---------------- */

export const DIP = {
  /** How often a waiting dip entry checks the price. */
  pollMs: 5000,
  /** After a send that didn't go through, wait this long and try again, at most maxAttempts times. */
  retryMs: 10_000,
  maxAttempts: 3,
};

export interface DipRow {
  dir: "up" | "down";
  trigger: number;
  expiresAt: number | null;
  attempts: number | null;
}

export type DipStep = { kind: "wait"; recheckMs: number } | { kind: "fire" } | { kind: "expire"; error: string };

/** A long enters when the price falls to the dip; a short when it rises to it. No price: keep waiting. */
export function dipStep(o: DipRow, price: number | null, nowSec: number): DipStep {
  if (o.expiresAt != null && nowSec >= o.expiresAt)
    return { kind: "expire", error: "The price didn't reach your dip in time. Nothing was opened." };
  if (price == null || !(price > 0)) return { kind: "wait", recheckMs: DIP.pollMs };
  const hit = o.dir === "up" ? price <= o.trigger : price >= o.trigger;
  return hit ? { kind: "fire" } : { kind: "wait", recheckMs: DIP.pollMs };
}
