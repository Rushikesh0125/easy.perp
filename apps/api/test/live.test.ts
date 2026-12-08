import { describe, expect, it } from "vitest";
import {
  CLOSE_GRACE_SEC,
  type ChainView,
  DIP,
  dipStep,
  EXIT_SLIPPAGE,
  exitSlippage,
  type OrderRow,
  RECHECK,
  stepOrder,
  stepPosition,
  TIMEOUTS,
} from "../src/live/flow";
import { validateOrder } from "../src/live/validate";

const good = { idemKey: "EP-ABC123", sym: "SOL", dir: "up" as const, collUsd: 20, sizeUsd: 100, stop: 70, target: 80 };

describe("validateOrder", () => {
  const P = 72;
  it("accepts a sane long", () => expect(validateOrder(good, P)).toMatchObject({ ok: true }));
  it("accepts a sane short", () => expect(validateOrder({ ...good, dir: "down", stop: 74, target: 66 }, P)).toMatchObject({ ok: true }));
  it.each([
    ["missing idempotency key", { idemKey: "" }, "idempotency"],
    ["unknown market", { sym: "DOGE" }, "market"],
    ["dip entry without a price", { entryMode: "dip" }, "entry price"],
    ["dip entry above the price (long)", { entryMode: "dip", entry: 72.05 }, "already at your dip"],
    ["dip entry too far away", { entryMode: "dip", entry: 40, stop: 38, target: 45 }, "too far"],
    ["dip entry waiting too long", { entryMode: "dip", entry: 71, waitSec: 400 * 3600 }, "16 days"],
    ["dip exit above the dip", { entryMode: "dip", entry: 69, stop: 69.5 }, "past your planned exit"],
    ["collateral under $10", { collUsd: 5, sizeUsd: 20 }, "at least $10"],
    ["collateral over the cap", { collUsd: 5000, sizeUsd: 10000 }, "capped"],
    ["leverage over 100x", { collUsd: 10, sizeUsd: 1500 }, "leverage"],
    ["long stop above price", { stop: 73 }, "past your planned exit"],
    ["long target below price", { target: 71 }, "past your target"],
    ["stop beyond forced close", { collUsd: 10, sizeUsd: 900, stop: 60 }, "forced-close"],
    ["time exit over 16 days", { timedExitH: 400 }, "16 days"],
  ])("rejects %s", (_n, ov, msg) => {
    const r = validateOrder({ ...good, ...ov } as never, P);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain(msg);
  });
  it("checks a dip entry against the dip price, not the current price", () => {
    // Exit 68 is fine for an entry at 69; the exit and forced close are measured from the dip.
    const r = validateOrder({ ...good, entryMode: "dip", entry: 69, stop: 68, waitSec: 3600 }, P);
    expect(r).toMatchObject({ ok: true, order: { dip: { entry: 69, waitSec: 3600 } } });
    expect(validateOrder({ ...good, dir: "down", entryMode: "dip", entry: 75, stop: 76, target: 70 }, P)).toMatchObject({ ok: true });
  });
  it("leaves enter-now orders without a dip", () => expect(validateOrder(good, P)).toMatchObject({ ok: true, order: { dip: null } }));
  it("accepts extra targets between the price and the last target, sorted", () => {
    const r = validateOrder({ ...good, targets: [78, 74] }, P);
    expect(r).toMatchObject({ ok: true, order: { targets: [74, 78] } });
  });
  it("rejects extra targets outside the range or too many", () => {
    expect(validateOrder({ ...good, targets: [85] }, P).ok).toBe(false);
    expect(validateOrder({ ...good, targets: [70] }, P).ok).toBe(false);
    expect(validateOrder({ ...good, targets: [73, 74, 75, 76] }, P).ok).toBe(false);
  });
  it("rejects a split that leaves parts too small", () =>
    expect(validateOrder({ ...good, collUsd: 10, sizeUsd: 25, targets: [74, 76] }, P)).toMatchObject({ ok: false }));
  it("rejects a short whose stop is below the price", () =>
    expect(validateOrder({ ...good, dir: "down", stop: 71, target: 66 }, P)).toMatchObject({ ok: false }));
});

function fakeChain(p: Partial<{ sig: "pending" | "ok" | "err"; pending: boolean; pos: { size: number; entry: number; coll: number; pnl: number } | null }>): ChainView {
  return {
    sigStatus: async () => p.sig ?? "ok",
    requestPending: async () => p.pending ?? false,
    position: async () => p.pos ?? null,
  };
}
const order = (o: Partial<OrderRow> = {}): OrderRow => ({
  state: "submitted", tx_sig: "sig", request_pda: "req", position_pda: "pos", submitted_at: 1000, base_size: 0, ...o,
});

describe("stepOrder", () => {
  it("keeps waiting while the transaction is unconfirmed", async () =>
    expect(await stepOrder(order(), fakeChain({ sig: "pending" }), 1010)).toEqual({ state: "submitted", recheckMs: RECHECK.fast }));
  it("fails if the transaction never lands", async () =>
    expect(await stepOrder(order(), fakeChain({ sig: "pending" }), 1000 + TIMEOUTS.confirmSec + 1)).toMatchObject({ state: "failed" }));
  it("fails if the transaction errored", async () =>
    expect(await stepOrder(order(), fakeChain({ sig: "err" }), 1010)).toMatchObject({ state: "failed", error: expect.stringContaining("still in your wallet") }));
  it("waits for the keeper while the request exists", async () =>
    expect(await stepOrder(order(), fakeChain({ pending: true }), 1010)).toEqual({ state: "waiting", recheckMs: RECHECK.fast }));
  it("keeps watching a slow fill instead of failing (it may still fill)", async () => {
    const at = (s: number) => stepOrder(order({ state: "waiting" }), fakeChain({ pending: true }), 1000 + s);
    expect(await at(TIMEOUTS.fillSec + 1)).toEqual({ state: "waiting", recheckMs: RECHECK.slow });
    expect(await at(20 * 60)).toEqual({ state: "waiting", recheckMs: RECHECK.verySlow });
  });
  it("stops watching an order that never resolved after a day", async () =>
    expect(await stepOrder(order({ state: "waiting" }), fakeChain({ pending: true }), 1000 + TIMEOUTS.giveUpSec + 1)).toMatchObject({
      state: "failed", error: expect.stringContaining("Positions"),
    }));
  it("fills when the request is gone and the position grew", async () =>
    expect(await stepOrder(order(), fakeChain({ pos: { size: 100, entry: 72.1, coll: 20, pnl: 0 } }), 1010)).toEqual({
      state: "filled", fill: { entry: 72.1, size: 100, coll: 20 }, recheckMs: null,
    }));
  it("counts only this order's size when merging into an existing position", async () =>
    expect(await stepOrder(order({ base_size: 50 }), fakeChain({ pos: { size: 150, entry: 72, coll: 40, pnl: 0 } }), 1010)).toMatchObject({
      fill: { size: 100 },
    }));
  it("reports a refunded order when the request closed without a fill", async () =>
    expect(await stepOrder(order({ base_size: 50 }), fakeChain({ pos: { size: 50, entry: 72, coll: 20, pnl: 0 } }), 1010)).toMatchObject({
      state: "failed", error: expect.stringContaining("back in your wallet"),
    }));
});

describe("stepPosition", () => {
  const row = { state: "open" as const, position_pda: "pos", base_pnl: 1.5, timed_exit_at: null, needs: "protect" };
  it("keeps watching an open position and keeps what the user must do", async () =>
    expect(await stepPosition(row, fakeChain({ pos: { size: 100, entry: 72, coll: 20, pnl: 1.5 } }), 2000)).toEqual({
      closed: null, needs: "protect", recheckMs: RECHECK.position,
    }));
  it("asks the user to close when the trade time is reached", async () =>
    expect(await stepPosition({ ...row, needs: null, timed_exit_at: 1500 }, fakeChain({ pos: { size: 100, entry: 72, coll: 20, pnl: 0 } }), 2000)).toMatchObject({
      needs: "close",
    }));
  it("closes with realised PnL measured from the open", async () =>
    expect(await stepPosition(row, fakeChain({ pos: { size: 0, entry: 72, coll: 0, pnl: -2.25 } }), 2000)).toEqual({
      closed: { pnl: -3.75 }, recheckMs: null,
    }));
  it("polls fast while an exit is in flight", async () =>
    expect(await stepPosition({ ...row, state: "exit" }, fakeChain({ pos: { size: 100, entry: 72, coll: 20, pnl: 0 } }), 2000)).toMatchObject({
      recheckMs: RECHECK.fast,
    }));

  const open = { size: 100, entry: 72, coll: 20, pnl: 0 };
  const exiting = { ...row, state: "exit" as const, needs: null, close_request_pda: "closeReq", close_submitted_at: 1000, close_attempts: 1 };
  it("reopens a position whose close the keeper refused, so the user can close again with a wider limit", async () => {
    const r = await stepPosition(exiting, fakeChain({ pos: open, pending: false }), 1000 + CLOSE_GRACE_SEC + 1);
    expect(r).toMatchObject({ closed: null, needs: "close", recheckMs: RECHECK.position });
    expect((r as { reopen?: string }).reopen).toMatch(/still open.*4%/);
  });
  it("keeps waiting while the close request is still with the keeper", async () =>
    expect(await stepPosition(exiting, fakeChain({ pos: open, pending: true }), 1100)).toMatchObject({
      recheckMs: RECHECK.fast,
      needs: null,
    }));
  it("gives the keeper a grace period before deciding the close failed", async () => {
    const r = await stepPosition(exiting, fakeChain({ pos: open, pending: false }), 1000 + CLOSE_GRACE_SEC - 1);
    expect((r as { reopen?: string }).reopen).toBeUndefined();
  });
  it("still records the receipt when the close did fill", async () =>
    expect(await stepPosition(exiting, fakeChain({ pos: { ...open, size: 0, pnl: 3 }, pending: false }), 2000)).toEqual({
      closed: { pnl: 1.5 },
      recheckMs: null,
    }));
});

describe("exit slippage", () => {
  it("starts wider than opens and widens on each retry, up to a ceiling", () => {
    expect([0, 1, 2, 3, 9].map(exitSlippage)).toEqual([0.02, 0.04, 0.07, 0.07, 0.07]);
    expect(exitSlippage(null)).toBe(0.02);
    expect(EXIT_SLIPPAGE[0]).toBeGreaterThan(0.01);
  });
});

describe("dipStep", () => {
  const long = { dir: "up" as const, trigger: 70, expiresAt: 2000, attempts: 0 };
  it("waits while a long's price is above the dip", () =>
    expect(dipStep(long, 71, 1000)).toEqual({ kind: "wait", recheckMs: DIP.pollMs }));
  it("fires when a long's price reaches the dip", () => expect(dipStep(long, 70, 1000)).toEqual({ kind: "fire" }));
  it("fires a short when the price rises to it", () =>
    expect(dipStep({ ...long, dir: "down", trigger: 75 }, 75.2, 1000)).toEqual({ kind: "fire" }));
  it("keeps waiting without a price", () => expect(dipStep(long, null, 1000)).toMatchObject({ kind: "wait" }));
  it("expires at the end of the wait, even at the dip", () => expect(dipStep(long, 69, 2000)).toMatchObject({ kind: "expire" }));
});
