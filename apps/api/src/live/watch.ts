/* OrderWatch Durable Object: one per order. Runs the order state machine on alarms until the order fills or
   fails, then keeps watching the resulting position until it closes and writes the receipt.
   With the funding vault on, it is also the crank: it registers coverage after the fill, settles it after 24h or
   once the position closed, and (in a separate instance per request) refunds the fee of an order that never filled. */
import { DurableObject } from "cloudflare:workers";
import { JUPITER } from "@easyperp/core";
import { FEE_RECEIPT_TTL_SEC } from "@easyperp/vault";
import type { Env } from "../env";
import { chainNowSec, crankRefund, crankRegister, crankSettle, settleDueAt, vaultEnabled } from "../vault";
import { chainView, closeEvent, getPrices } from "./chain";
import { type OrderRow, type PositionRow, stepOrder, stepPosition } from "./flow";

type Watch =
  | { kind: "order"; id: string }
  | { kind: "position"; id: string }
  /** Keep settling a closed position's coverage until it is paid (e.g. after a daily payout cap). */
  | { kind: "coverage"; id: string }
  /** Return the fee of an order that never filled, once its receipt has expired. */
  | { kind: "refund"; requestKey: string; at: number };

const RETRY_MS = 5 * 60_000;

/** Start a refund watcher for a fee receipt (its own Durable Object instance, so it never displaces another watch). */
export async function scheduleRefund(env: Env, requestKey: string, submittedAtSec: number) {
  const ns = env.ORDER_WATCH;
  if (!ns) return;
  const at = (submittedAtSec + FEE_RECEIPT_TTL_SEC + 30) * 1000;
  await ns
    .get(ns.idFromName(`refund:${requestKey}`))
    .fetch("https://watch/", { method: "POST", body: JSON.stringify({ kind: "refund", requestKey, at } satisfies Watch) });
}

export class OrderWatch extends DurableObject<Env> {
  /** Last chain-clock read for the coverage window, and whether it said settlement is due. */
  private chainCheckedAt = 0;
  private chainDue = false;

  override async fetch(req: Request) {
    const w = (await req.json()) as Watch;
    await this.ctx.storage.put("watch", w);
    await this.ctx.storage.setAlarm(w.kind === "refund" ? Math.max(Date.now() + 1000, w.at) : Date.now() + 1000);
    return new Response("ok");
  }

  override async alarm() {
    const w = await this.ctx.storage.get<Watch>("watch");
    if (!w) return;
    try {
      const next =
        w.kind === "order"
          ? await this.tickOrder(w.id)
          : w.kind === "position"
            ? await this.tickPosition(w.id)
            : w.kind === "coverage"
              ? await this.tickCoverage(w.id)
              : await this.tickRefund(w.requestKey, w.at);
      if (next) await this.ctx.storage.setAlarm(Date.now() + next);
    } catch (e) {
      console.error("watch tick failed", w, e);
      await this.ctx.storage.setAlarm(Date.now() + 5000); // RPC hiccup: retry
    }
  }

  private async tickOrder(id: string): Promise<number | null> {
    const db = this.env.DB;
    const o = await db.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first<OrderRow & Record<string, any>>();
    if (!o || (o.state !== "submitted" && o.state !== "waiting")) return null;
    const r = await stepOrder(o, chainView(this.env), Math.floor(Date.now() / 1000));
    if (r.state === "failed") {
      await db
        .prepare("UPDATE orders SET state = 'failed', error = ?, updated_at = unixepoch() WHERE id = ?")
        .bind(r.error, id)
        .run();
      // The open landed but never filled: its app fee sits in escrow until the receipt expires, then goes back.
      if (vaultEnabled(this.env) && o.app_fee && o.request_pda && o.tx_sig)
        await scheduleRefund(this.env, o.request_pda, o.submitted_at ?? Math.floor(Date.now() / 1000));
      return null;
    }
    if (r.state !== "filled") {
      if (r.state !== o.state)
        await db.prepare("UPDATE orders SET state = ?, updated_at = unixepoch() WHERE id = ?").bind(r.state, id).run();
      return r.recheckMs;
    }
    const posId = `pos_${id}`;
    const long = o.dir === "up";
    const lev = r.fill.size / (o.coll_usd || r.fill.size);
    const liq = r.fill.entry * (1 - (long ? 1 : -1) * (1 / lev - JUPITER.mmr));
    await db.batch([
      db.prepare("UPDATE orders SET state = 'filled', updated_at = unixepoch() WHERE id = ?").bind(id),
      db
        .prepare(
          `INSERT OR IGNORE INTO positions (id, user_id, order_id, market, side, dir, position_pda, entry, size_usd, collateral, sl, tp, liq,
             timed_exit_at, state, base_pnl, needs, targets_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',?,'protect',?)`,
        )
        .bind(
          posId,
          o.user_id,
          id,
          o.market,
          long ? "long" : "short",
          o.dir,
          o.position_pda,
          r.fill.entry,
          r.fill.size,
          o.coll_usd,
          o.stop,
          o.target,
          liq,
          o.timed_exit_at,
          o.base_pnl ?? 0,
          o.targets_json ?? "[]",
        ),
    ]);
    if (vaultEnabled(this.env) && o.app_fee && o.request_pda && o.position_pda)
      await this.register(posId, o.request_pda, o.position_pda, o.submitted_at).catch((e) =>
        console.error("coverage register failed", posId, e),
      );
    await this.ctx.storage.put("watch", { kind: "position", id: posId } satisfies Watch);
    return 3000;
  }

  /** Prove the fill to the vault and start coverage. If it can't be registered, the fee is refunded after expiry. */
  private async register(posId: string, requestKey: string, position: string, submittedAt: number | null) {
    const db = this.env.DB;
    const { result, openTime } = await crankRegister(this.env, { requestKey, position });
    if (result.ok) {
      await db
        .prepare("UPDATE positions SET cov_state = 'registered', cov_open_time = ?, cov_error = NULL WHERE id = ?")
        .bind(openTime, posId)
        .run();
      return;
    }
    // Couldn't register (for example the trade increased an existing, already covered position): no coverage, and
    // the fee goes back to the trader once the receipt expires.
    await db.prepare("UPDATE positions SET cov_state = 'none', cov_error = ? WHERE id = ?").bind(result.error, posId).run();
    await scheduleRefund(this.env, requestKey, submittedAt ?? Math.floor(Date.now() / 1000));
  }

  /** Settle a closed position's coverage, retrying while conditions that clear with time (daily cap, pause) hold. */
  private async tickCoverage(id: string): Promise<number | null> {
    const db = this.env.DB;
    const p = await db.prepare("SELECT * FROM positions WHERE id = ?").bind(id).first<Record<string, any>>();
    if (!p || p.cov_state !== "registered") return null;
    return this.settle(p);
  }

  /** One settle step. Returns when to try again (null = done or given up). */
  private async settle(p: Record<string, any>): Promise<number | null> {
    const r = await crankSettle(this.env, { position: p.position_pda, openTime: p.cov_open_time });
    if (r.state === "paid") {
      await this.env.DB.prepare(
        "UPDATE positions SET cov_state = 'settled', cov_paid = COALESCE(?, cov_paid), cov_error = NULL WHERE id = ?",
      )
        .bind(r.paid, p.id)
        .run();
      return null;
    }
    if (r.state === "pending") return r.inMs;
    await this.env.DB.prepare("UPDATE positions SET cov_error = ? WHERE id = ?").bind(r.error, p.id).run();
    return r.retryMs;
  }

  private async tickRefund(requestKey: string, at: number): Promise<number | null> {
    if (Date.now() < at) return at - Date.now();
    const r = await crankRefund(this.env, requestKey);
    if (r.ok) return null;
    console.error("fee refund failed", requestKey, r.error);
    return r.retry ? RETRY_MS : null;
  }

  private async tickPosition(id: string): Promise<number | null> {
    const db = this.env.DB;
    const p = await db.prepare("SELECT * FROM positions WHERE id = ?").bind(id).first<PositionRow & Record<string, any>>();
    if (!p || p.state === "closed") return null;
    const nowSec = Math.floor(Date.now() / 1000);
    // Coverage window over while the position is still open: settle it now (the position stays watched). The
    // program checks the window against the CHAIN clock, so decide on the chain clock too (read at most once a
    // minute per position, and only while coverage is registered).
    if (vaultEnabled(this.env) && p.cov_state === "registered" && p.cov_open_time) {
      if (Date.now() - this.chainCheckedAt > 60_000 || this.chainDue) {
        this.chainCheckedAt = Date.now();
        this.chainDue = (await chainNowSec(this.env).catch(() => nowSec)) >= settleDueAt(p.cov_open_time);
      }
      if (this.chainDue) await this.settle(p).catch((e) => console.error("coverage settle failed", id, e));
    }
    const r = await stepPosition(p, chainView(this.env), nowSec);
    if (!r.closed) {
      if (r.reopen) {
        await db
          .prepare(
            "UPDATE positions SET state = 'open', needs = 'close', close_sig = NULL, close_error = ? WHERE id = ? AND state = 'exit'",
          )
          .bind(r.reopen, id)
          .run();
        return r.recheckMs;
      }
      if (r.needs !== p.needs) await db.prepare("UPDATE positions SET needs = ? WHERE id = ?").bind(r.needs, id).run();
      return r.recheckMs;
    }
    // Closed on chain: write the receipt. Exact from Jupiter's close event when it can be read; otherwise
    // Jupiter's realised PnL is the net result and the split is estimated from the current price.
    const ev = p.position_pda ? await closeEvent(this.env, p.position_pda).catch(() => null) : null;
    const g = p.dir === "up" ? 1 : -1;
    const net = r.closed.pnl;
    const openFee = p.size_usd * JUPITER.feeOpen;
    // Without the event, work the exit price back from Jupiter's realised result (net + open and close fees; borrow
    // is small and ignored). The price at the moment we notice the close can be far from where it actually filled.
    const implied =
      p.size_usd > 0 ? p.entry * (1 + (g * (net + openFee + p.size_usd * JUPITER.feeClose)) / p.size_usd) : null;
    const estPx =
      implied && Number.isFinite(implied) && implied > 0
        ? implied
        : ((await getPrices(this.env).catch(() => null))?.[p.market as "SOL"] ?? p.entry);
    const px = ev?.price ?? estPx;
    const priceResult = ev ? ev.pnl : (p.size_usd * g * (px - p.entry)) / p.entry;
    // With the event: borrow is exact, and fees are the rest (open fee + close fee + price impact), so the parts
    // add up to the realised result. Without it: fees are estimated and borrow is the rest.
    const fees = ev ? priceResult - ev.borrowUsd - net : openFee + p.size_usd * JUPITER.feeClose;
    const borrow = ev ? ev.borrowUsd : priceResult - fees - net;
    const reason =
      ev?.kind === "liquidation" ? "liq" : p.close_sig ? "manual" : Math.abs(px - p.tp) < Math.abs(px - p.sl) ? "target" : "exit";
    const estNet = priceResult - openFee - p.size_usd * JUPITER.feeClose;
    await db.batch([
      db.prepare("UPDATE positions SET state = 'closed', needs = NULL, pending_hash = NULL WHERE id = ?").bind(id),
      db
        .prepare(
          `INSERT OR IGNORE INTO receipts (id, position_id, exit, reason, price_result, fees, borrow, net, returned, est_net, diff, tx_sig)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(
          `rcp_${id}`,
          id,
          px,
          reason,
          priceResult,
          fees,
          borrow,
          net,
          ev ? ev.returned : Math.max(0, p.collateral + net),
          estNet,
          net - estNet,
          ev?.sig ?? p.close_sig,
        ),
    ]);
    // Closed inside the coverage window: settle what the position paid while it was open.
    if (vaultEnabled(this.env) && p.cov_state === "registered") {
      await this.ctx.storage.put("watch", { kind: "coverage", id } satisfies Watch);
      return 5000; // give the close a moment to finalize, then settle (and retry if the daily cap is reached)
    }
    return null;
  }
}
