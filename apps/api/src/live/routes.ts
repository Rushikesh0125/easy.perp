/* Live trading routes. The server builds every transaction; the user's wallet signs it; we relay only that exact
   message (hash match), co-signing as fee payer when sponsorship is on. */
import {
  buildClose,
  buildOpen,
  buildProtect,
  type NonceRole,
  nonceSetupInstructions,
  positionAddress,
  readNonces,
  readPosition,
  toNonceWire,
  toWire,
  usd6,
} from "@easyperp/jupiter";
import { address } from "@solana/kit";
import { Hono } from "hono";
import type { AuthVars } from "../auth";
import type { Env } from "../env";
import { closeCheckpointInstruction, coverageView, feeInstruction } from "../vault";
import { checkForLater, feePayerFor, getPrices, getVenue, messageHashOfWire, relay, rpcOf, tradePrices } from "./chain";
import { exitSlippage, TIMEOUTS } from "./flow";
import { blockOpen } from "./health";
import { PriceUnavailable } from "./prices";
import { validateOrder } from "./validate";

type Ctx = { Bindings: Env; Variables: AuthVars };
export const live = new Hono<Ctx>();

async function walletOf(env: Env, userId: string) {
  const r = await env.DB.prepare("SELECT wallet FROM users WHERE privy_id = ?").bind(userId).first<{ wallet: string | null }>();
  return r?.wallet ?? null;
}
function watch(env: Env & { ORDER_WATCH?: DurableObjectNamespace }, key: string, body: unknown) {
  const ns = env.ORDER_WATCH;
  if (!ns) return Promise.resolve();
  return ns.get(ns.idFromName(key)).fetch("https://watch/", { method: "POST", body: JSON.stringify(body) });
}
/** An armed dip entry is still 'confirm' in the table (signed, not sent); the API calls it 'armed'. */
const isArmed = (o: Record<string, any>) => o.state === "confirm" && o.armed_at != null;
const orderOut = (o: Record<string, any>) => ({
  id: o.id,
  idemKey: o.idem_key,
  state: isArmed(o) ? "armed" : o.state,
  entryMode: o.entry_mode ?? "now",
  trigger: o.trigger_price ?? null,
  expiresAt: o.expires_at ?? null,
  error: o.error,
  sym: o.market,
  dir: o.dir,
  collUsd: o.coll_usd,
  sizeUsd: o.size_usd,
  stop: o.stop,
  target: o.target,
  txSig: o.tx_sig,
  createdAt: o.created_at,
  /** Sent, but filling is taking longer than usual. The money is safe either way: it opens or comes back. */
  slow:
    (o.state === "submitted" || o.state === "waiting") &&
    !!o.submitted_at &&
    Date.now() / 1000 - o.submitted_at > TIMEOUTS.fillSec,
});

/** Prepare an open: validates, builds the Jupiter request, returns the unsigned transaction. Idempotent per key. */
live.post("/orders", async (c) => {
  const userId = c.get("userId");
  const wallet = await walletOf(c.env, userId);
  if (!wallet) return c.json({ error: "register your wallet first" }, 400);
  const body = await c.req.json();
  const existing = await c.env.DB.prepare("SELECT * FROM orders WHERE user_id = ? AND idem_key = ?")
    .bind(userId, body?.idemKey ?? "")
    .first<Record<string, any>>();
  if (existing && (existing.state !== "confirm" || existing.armed_at))
    return c.json({ order: orderOut(existing), transaction: null });
  const prices = await tradePrices(c.env).catch(() => null);
  if (!prices) return c.json({ error: new PriceUnavailable().message }, 503);
  const v = validateOrder(body, prices[body?.sym as "SOL"] ?? 0);
  if (!v.ok) return c.json({ error: v.error }, 422);
  const o = v.order;
  // Paused price feed or no room in the pool: say so now instead of sending an order that can't fill.
  // A dip entry is checked again when it fires (Jupiter refunds it if it can't fill then).
  if (!o.dip) {
    const blocked = await blockOpen(c.env, prices, o.sym as "SOL", o.dir, o.sizeUsd);
    if (blocked) return c.json({ error: blocked.error, reason: blocked.reason }, blocked.status);
  }
  const venue = await getVenue(c.env);
  const rpc = rpcOf(c.env);
  const owner = address(wallet);
  // A dip entry is signed now and sent later on the wallet's own durable nonces: one waiting dip per wallet.
  let nonces: Awaited<ReturnType<typeof readNonces>> | null = null;
  if (o.dip) {
    const other = await c.env.DB.prepare(
      "SELECT id FROM orders WHERE user_id = ? AND state = 'confirm' AND armed_at IS NOT NULL AND id != ?",
    )
      .bind(userId, existing?.id ?? "")
      .first();
    if (other) return c.json({ error: "you already have an order waiting for a dip; cancel it first" }, 409);
    nonces = await readNonces(rpc, owner);
    if (!nonces.entry.value || !nonces.protect.value)
      return c.json({ error: "a one-time setup is needed for dip orders", needsSetup: true }, 409);
  }
  const pda = await positionAddress(venue, owner, o.sym as "SOL", o.dir);
  const before = await readPosition(rpc, pda);
  const built = await buildOpen(venue, {
    owner,
    sym: o.sym as "SOL",
    dir: o.dir,
    collUsd: o.collUsd,
    sizeUsd: o.sizeUsd,
    // A dip entry's price limit is set around the dip, so it can only fill near the price the user drew.
    price: o.dip?.entry ?? prices[o.sym as "SOL"],
  });
  // Funding vault (when enabled): the app fee is escrowed in this same transaction, keyed by the Jupiter request.
  const fee = await feeInstruction(c.env, rpc, owner, o.sym as "SOL", built.positionRequest, o.sizeUsd).catch((e) => {
    console.error("vault fee unavailable; opening without coverage", e);
    return null;
  });
  const payer = await feePayerFor(c.env, owner);
  const openIxs = fee ? [fee.ix, ...built.instructions] : built.instructions;
  let tx: string;
  let protectTx: string | null = null;
  if (o.dip && nonces) {
    tx = toNonceWire(openIxs, payer, { address: nonces.entry.address, value: nonces.entry.value!, authority: owner });
    // The exit and target, signed now too, sent as soon as the entry fills.
    const prot = await buildProtect(venue, {
      owner,
      sym: o.sym as "SOL",
      dir: o.dir,
      stop: o.stop,
      target: o.target,
      extraTargets: o.targets,
      partialSizeUsd: o.sizeUsd / (o.targets.length + 1),
    });
    protectTx = toNonceWire(
      prot.instructions,
      payer,
      { address: nonces.protect.address, value: nonces.protect.value!, authority: owner },
      protectCu(o.targets.length),
    );
  } else tx = await toWire(rpc, openIxs, payer);
  const hash = await messageHashOfWire(tx);
  const protectHash = protectTx ? await messageHashOfWire(protectTx) : null;
  const expiresAt = o.dip ? Math.floor(Date.now() / 1000) + o.dip.waitSec : null;
  const id = existing?.id ?? `ord_${crypto.randomUUID()}`;
  const timedAt = o.timedExitH ? Math.floor(Date.now() / 1000 + o.timedExitH * 3600) : null;
  await c.env.DB.prepare(
    `INSERT INTO orders (id, idem_key, user_id, kind, state, request_pda, position_pda, market, dir, coll_usd, size_usd, stop, target,
       timed_exit_at, msg_hash, base_size, base_pnl, targets_json, app_fee, entry_mode, trigger_price, protect_hash, expires_at)
     VALUES (?1, ?2, ?3, 'open', 'confirm', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)
     ON CONFLICT(id) DO UPDATE SET request_pda = ?4, stop = ?10, target = ?11, msg_hash = ?13, base_size = ?14, base_pnl = ?15,
       targets_json = ?16, app_fee = ?17, entry_mode = ?18, trigger_price = ?19, protect_hash = ?20, expires_at = ?21,
       updated_at = unixepoch()`,
  )
    .bind(
      id,
      o.idemKey,
      userId,
      built.positionRequest,
      pda,
      o.sym,
      o.dir,
      o.collUsd,
      o.sizeUsd,
      o.stop,
      o.target,
      timedAt,
      hash,
      before ? usd6(before.sizeUsd) : 0,
      before ? usd6(before.realisedPnlUsd) : 0,
      JSON.stringify(o.targets),
      fee?.feeUsd ?? null,
      o.dip ? "dip" : "now",
      o.dip?.entry ?? null,
      protectHash,
      expiresAt,
    )
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first<Record<string, any>>();
  return c.json({ order: orderOut(row!), transaction: tx, protectTransaction: protectTx, appFee: fee?.feeUsd ?? null });
});

const protectCu = (extraTargets: number) => 130_000 * (extraTargets + 2) + 50_000;

/** One-time setup for dip orders: the wallet's two nonce accounts (the wallet pays about 0.003 SOL of rent, which
 *  it keeps and can withdraw). Returns null when they already exist. */
live.post("/nonces", async (c) => {
  const userId = c.get("userId");
  const wallet = await walletOf(c.env, userId);
  if (!wallet) return c.json({ error: "register your wallet first" }, 400);
  const rpc = rpcOf(c.env);
  const owner = address(wallet);
  const n = await readNonces(rpc, owner);
  const missing = (Object.keys(n) as NonceRole[]).filter((k) => !n[k].value);
  if (!missing.length) return c.json({ ready: true, transaction: null });
  const tx = await toWire(rpc, await nonceSetupInstructions(rpc, owner, missing), await feePayerFor(c.env, owner), 50_000);
  await c.env.DB.prepare("UPDATE users SET nonce_hash = ? WHERE privy_id = ?")
    .bind(await messageHashOfWire(tx), userId)
    .run();
  return c.json({ ready: false, transaction: tx });
});

live.post("/nonces/submit", async (c) => {
  const userId = c.get("userId");
  const u = await c.env.DB.prepare("SELECT wallet, nonce_hash FROM users WHERE privy_id = ?")
    .bind(userId)
    .first<{ wallet: string | null; nonce_hash: string | null }>();
  if (!u?.wallet || !u.nonce_hash) return c.json({ error: "nothing to submit" }, 404);
  const { transaction } = await c.req.json<{ transaction: string }>();
  const r = await relay(c.env, userId, u.wallet, transaction, u.nonce_hash);
  if (!r.ok) return c.json({ error: r.error, logs: r.logs }, r.status);
  await c.env.DB.prepare("UPDATE users SET nonce_hash = NULL WHERE privy_id = ?").bind(userId).run();
  return c.json({ signature: r.signature });
});

live.get("/nonces", async (c) => {
  const wallet = await walletOf(c.env, c.get("userId"));
  if (!wallet) return c.json({ ready: false });
  const n = await readNonces(rpcOf(c.env), address(wallet));
  return c.json({ ready: !!(n.entry.value && n.protect.value) });
});

/** Arm a dip entry: store the wallet-signed entry and protect transactions; OrderWatch sends the entry when the
 *  price gets to the dip. Both are checked now (our exact messages, the wallet's signatures, the sponsor policy). */
live.post("/orders/:id/arm", async (c) => {
  const userId = c.get("userId");
  const o = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), userId)
    .first<Record<string, any>>();
  if (!o) return c.json({ error: "order not found" }, 404);
  if (o.entry_mode !== "dip") return c.json({ error: "only dip entries can wait" }, 400);
  if (o.state !== "confirm" || o.armed_at) return c.json({ order: orderOut(o) }); // duplicate: no-op
  const wallet = (await walletOf(c.env, userId))!;
  const { transaction, protectTransaction } = await c.req.json<{ transaction: string; protectTransaction: string }>();
  const a = await checkForLater(c.env, wallet, transaction, o.msg_hash, true);
  if (!a.ok) return c.json({ error: a.error, logs: a.logs }, a.status);
  const b = await checkForLater(c.env, wallet, protectTransaction, o.protect_hash, false);
  if (!b.ok) return c.json({ error: b.error }, b.status);
  const r = await c.env.DB.prepare(
    `UPDATE orders SET armed_tx = ?, protect_tx = ?, armed_at = unixepoch(), updated_at = unixepoch()
     WHERE id = ? AND state = 'confirm' AND armed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM orders WHERE user_id = ? AND state = 'confirm' AND armed_at IS NOT NULL)`,
  )
    .bind(transaction, protectTransaction, o.id, userId)
    .run();
  if (!r.meta.changes) return c.json({ error: "you already have an order waiting for a dip; cancel it first" }, 409);
  await watch(c.env, o.id, { kind: "dip", id: o.id });
  const row = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(o.id).first<Record<string, any>>();
  return c.json({ order: orderOut(row!) });
});

/** Cancel a waiting dip entry. We drop the signed transactions, so nothing can send them. */
live.post("/orders/:id/cancel", async (c) => {
  const r = await c.env.DB.prepare(
    `UPDATE orders SET state = 'cancelled', error = 'Cancelled', armed_tx = NULL, protect_tx = NULL, updated_at = unixepoch()
     WHERE id = ? AND user_id = ? AND state = 'confirm' AND armed_at IS NOT NULL`,
  )
    .bind(c.req.param("id"), c.get("userId"))
    .run();
  if (!r.meta.changes) return c.json({ error: "this order isn't waiting any more" }, 409);
  return c.json({ ok: true });
});

/** Relay the wallet-signed open transaction and start watching it. */
live.post("/orders/:id/submit", async (c) => {
  const userId = c.get("userId");
  const o = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), userId)
    .first<Record<string, any>>();
  if (!o) return c.json({ error: "order not found" }, 404);
  if (o.state !== "confirm") return c.json({ order: orderOut(o) }); // duplicate submit: no-op
  const wallet = (await walletOf(c.env, userId))!;
  const { transaction } = await c.req.json<{ transaction: string }>();
  const r = await relay(c.env, userId, wallet, transaction, o.msg_hash);
  if (!r.ok) return c.json({ error: r.error, logs: r.logs }, r.status);
  await c.env.DB.prepare(
    "UPDATE orders SET state = 'submitted', tx_sig = ?, submitted_at = unixepoch(), updated_at = unixepoch() WHERE id = ?",
  )
    .bind(r.signature, o.id)
    .run();
  await watch(c.env, o.id, { kind: "order", id: o.id });
  return c.json({ order: { ...orderOut(o), state: "submitted", txSig: r.signature } });
});

live.get("/orders/:id", async (c) => {
  const o = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), c.get("userId"))
    .first<Record<string, any>>();
  if (!o) return c.json({ error: "order not found" }, 404);
  const pos = await c.env.DB.prepare("SELECT id FROM positions WHERE order_id = ?").bind(o.id).first<{ id: string }>();
  return c.json({ order: orderOut(o), positionId: pos?.id ?? null });
});

/** Open positions (with a live mark) and recent receipts. */
live.get("/positions", async (c) => {
  const userId = c.get("userId");
  const [pos, rcp, prices, armed, opening] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM positions WHERE user_id = ? AND state != 'closed' ORDER BY opened_at DESC")
      .bind(userId)
      .all<Record<string, any>>(),
    c.env.DB.prepare(
      "SELECT r.*, p.market, p.dir, p.entry, p.size_usd, p.collateral, p.cov_paid, p.opened_at FROM receipts r JOIN positions p ON p.id = r.position_id WHERE p.user_id = ? ORDER BY r.closed_at DESC LIMIT 20",
    )
      .bind(userId)
      .all<Record<string, any>>(),
    getPrices(c.env).catch(() => null),
    c.env.DB.prepare(
      "SELECT * FROM orders WHERE user_id = ? AND state = 'confirm' AND armed_at IS NOT NULL ORDER BY armed_at DESC",
    )
      .bind(userId)
      .all<Record<string, any>>(),
    c.env.DB.prepare(
      "SELECT * FROM orders WHERE user_id = ? AND kind = 'open' AND state IN ('submitted', 'waiting') ORDER BY submitted_at DESC",
    )
      .bind(userId)
      .all<Record<string, any>>(),
  ]);
  return c.json({
    /** Sent and still opening (usually seconds; longer when the market is busy). */
    opening: opening.results.map(orderOut),
    waiting: armed.results.map((o) => ({ ...orderOut(o), mark: prices?.[o.market as "SOL"] ?? null })),
    positions: pos.results.map((p) => ({
      id: p.id,
      sym: p.market,
      dir: p.dir,
      entry: p.entry,
      sizeUsd: p.size_usd,
      collUsd: p.collateral,
      stop: p.sl,
      target: p.tp,
      liq: p.liq,
      state: p.state,
      needs: p.needs,
      protected: !!p.protect_sig,
      timedExitAt: p.timed_exit_at,
      openedAt: p.opened_at,
      closeError: p.close_error ?? null,
      coverage: coverageView(p, Math.floor(Date.now() / 1000)),
      nextExitSlippage: exitSlippage(p.close_attempts),
      mark: prices?.[p.market as "SOL"] ?? null,
    })),
    receipts: rcp.results.map((r) => ({
      id: r.id,
      positionId: r.position_id,
      sym: r.market,
      dir: r.dir,
      entry: r.entry,
      exit: r.exit,
      sizeUsd: r.size_usd,
      collUsd: r.collateral,
      reason: r.reason,
      priceResult: r.price_result,
      fees: r.fees,
      borrow: r.borrow,
      net: r.net,
      returned: r.returned,
      txSig: r.tx_sig,
      openedAt: r.opened_at,
      closedAt: r.closed_at,
      borrowRefund: r.cov_paid ?? null,
    })),
  });
});

/** Build the protect (TP+SL) or close transaction for a position. */
live.post("/positions/:id/:kind{protect|close}", async (c) => {
  const userId = c.get("userId");
  const p = await c.env.DB.prepare("SELECT * FROM positions WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), userId)
    .first<Record<string, any>>();
  if (!p || p.state === "closed") return c.json({ error: "position not found or closed" }, 404);
  const kind = c.req.param("kind") as "protect" | "close";
  if (kind === "protect" && p.protect_sig) return c.json({ error: "exit and target are already set" }, 409);
  if (kind === "close" && p.state === "exit") return c.json({ error: "already closing" }, 409);
  const wallet = address((await walletOf(c.env, userId))!);
  const venue = await getVenue(c.env);
  const rpc = rpcOf(c.env);
  const target = { owner: wallet, sym: p.market as "SOL", dir: p.dir as "up" | "down" };
  const extras: number[] = JSON.parse(p.targets_json || "[]");
  if (kind === "protect") {
    const built = await buildProtect(venue, {
      ...target,
      stop: p.sl,
      target: p.tp,
      extraTargets: extras,
      partialSizeUsd: p.size_usd / (extras.length + 1),
    });
    const tx = await toWire(rpc, built.instructions, await feePayerFor(c.env, wallet), protectCu(extras.length));
    await c.env.DB.prepare("UPDATE positions SET pending_kind = 'protect', pending_hash = ? WHERE id = ?")
      .bind(await messageHashOfWire(tx), p.id)
      .run();
    return c.json({ transaction: tx });
  }
  // Close: the price limit comes from a FRESH price (never a stale fallback) and widens after a refused close.
  const prices = await tradePrices(c.env).catch(() => null);
  if (!prices) return c.json({ error: new PriceUnavailable().message }, 503);
  const price = prices[p.market as "SOL"];
  const slippage = exitSlippage(p.close_attempts);
  const built = await buildClose(venue, { ...target, price, slippage });
  // Funding vault: the trader's own close checkpoints their coverage, so it ends exactly when they left.
  // Never let a vault problem block an exit.
  const checkpoint = await closeCheckpointInstruction(c.env, rpc, wallet, p.market as "SOL", address(p.position_pda)).catch(
    (e) => {
      console.error("vault checkpoint unavailable; closing without it", e);
      return null;
    },
  );
  const tx = await toWire(
    rpc,
    checkpoint ? [checkpoint, ...built.instructions] : built.instructions,
    await feePayerFor(c.env, wallet),
    checkpoint ? 300_000 : 250_000,
  );
  await c.env.DB.prepare("UPDATE positions SET pending_kind = 'close', pending_hash = ?, close_request_pda = ? WHERE id = ?")
    .bind(await messageHashOfWire(tx), built.positionRequest, p.id)
    .run();
  const limitPrice = price * (p.dir === "up" ? 1 - slippage : 1 + slippage);
  return c.json({ transaction: tx, slippage, limitPrice });
});

live.post("/positions/:id/submit", async (c) => {
  const userId = c.get("userId");
  const p = await c.env.DB.prepare("SELECT * FROM positions WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), userId)
    .first<Record<string, any>>();
  if (!p || !p.pending_kind) return c.json({ error: "nothing to submit" }, 404);
  const { transaction } = await c.req.json<{ transaction: string }>();
  const r = await relay(c.env, userId, (await walletOf(c.env, userId))!, transaction, p.pending_hash);
  if (!r.ok) return c.json({ error: r.error, logs: r.logs }, r.status);
  const sql =
    p.pending_kind === "protect"
      ? "UPDATE positions SET protect_sig = ?, needs = NULL, pending_kind = NULL, pending_hash = NULL WHERE id = ?"
      : `UPDATE positions SET close_sig = ?, state = 'exit', needs = NULL, pending_kind = NULL, pending_hash = NULL,
           close_submitted_at = unixepoch(), close_attempts = close_attempts + 1, close_error = NULL WHERE id = ?`;
  await c.env.DB.prepare(sql).bind(r.signature, p.id).run();
  await watch(c.env, p.order_id ?? p.id, { kind: "position", id: p.id });
  return c.json({ signature: r.signature });
});
