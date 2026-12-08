/* Live trading on Phoenix Perps. Same contract as the Jupiter routes: the server builds every transaction, the
   user's wallet signs it, and we relay only that exact message (co-signing as fee payer when sponsorship is on).
   Phoenix itself holds positions, resting dip orders and the attached exit and target, so there is no watcher:
   reads come straight from Phoenix's API. Sign-up is the exception: Phoenix's onboarder co-signs it, so it is sent
   through Phoenix's own endpoint, with the user's wallet paying the fee and account rent. */
import { PHOENIX } from "@easyperp/core";
import { toWire } from "@easyperp/jupiter";
import {
  buildCancel,
  buildClose,
  buildOpen,
  buildRegister,
  buildWithdraw,
  MARKETS,
  type MarketSym,
  type PhxMarket,
  readAccount,
  readAccountOnchain,
  readMarkets,
  sendRegister,
} from "@easyperp/phoenix";
import { address, getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import { Hono } from "hono";
import type { AuthVars } from "../auth";
import type { Env } from "../env";
import { feePayerFor, messageHashOfWire, relay, rpcOf, sha256hex } from "./chain";
import { validateOrder } from "./validate";

type Ctx = { Bindings: Env; Variables: AuthVars };
export const phoenix = new Hono<Ctx>();

/** Slippage limits for entering now and for closing (fraction of the price). */
export const PHX_SLIPPAGE = { open: 0.01, close: 0.02 };

const rpcUrl = (env: Env) => env.RPC_URL || "https://api.mainnet-beta.solana.com";
/** Fork mode (see Env.PHOENIX_FORK): only ever against a localhost RPC, never mainnet. */
export const phxFork = (env: Env) =>
  env.PHOENIX_FORK === "1" && /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(env.RPC_URL ?? "");
/** The trader's account and the markets. On a fork the account is read from the chain (Phoenix's API can't see it). */
async function accountAndMarkets(env: Env, wallet: string): Promise<[Awaited<ReturnType<typeof readAccount>>, PhxMarket[]]> {
  const markets = await readMarkets(rpcUrl(env));
  const account = phxFork(env) ? await readAccountOnchain(rpcUrl(env), wallet, markets) : await readAccount(rpcUrl(env), wallet);
  return [account, markets];
}
async function walletOf(env: Env, userId: string) {
  const r = await env.DB.prepare("SELECT wallet FROM users WHERE privy_id = ?").bind(userId).first<{ wallet: string | null }>();
  return r?.wallet ?? null;
}
const isMarket = (s: unknown): s is MarketSym => MARKETS.includes(s as MarketSym);

async function saveTx(
  env: Env,
  userId: string,
  kind: string,
  tx: string,
  extra: { idemKey?: string; market?: string; dir?: string; details?: unknown } = {},
) {
  const id = `phx_${crypto.randomUUID()}`;
  await env.DB.prepare(
    `INSERT INTO phx_txs (id, user_id, kind, idem_key, market, dir, details_json, msg_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(user_id, idem_key) WHERE idem_key IS NOT NULL DO UPDATE SET id = ?1, msg_hash = ?8, details_json = ?7,
       state = 'prepared', error = NULL, updated_at = unixepoch()`,
  )
    .bind(
      id,
      userId,
      kind,
      extra.idemKey ?? null,
      extra.market ?? null,
      extra.dir ?? null,
      JSON.stringify(extra.details ?? null),
      await messageHashOfWire(tx),
    )
    .run();
  return id;
}

/** The Phoenix account (registration, collateral, positions, waiting dips) and live market facts. */
phoenix.get("/phoenix/account", async (c) => {
  const wallet = await walletOf(c.env, c.get("userId"));
  if (!wallet) return c.json({ error: "register your wallet first" }, 400);
  const [account, markets] = await accountAndMarkets(c.env, wallet);
  return c.json({ wallet, account, markets, slippage: PHX_SLIPPAGE });
});

/** Sign-up, once per wallet. Returns null when the account exists. The wallet pays the fee and account rent. */
phoenix.post("/phoenix/register", async (c) => {
  const userId = c.get("userId");
  const wallet = await walletOf(c.env, userId);
  if (!wallet) return c.json({ error: "register your wallet first" }, 400);
  // Phoenix's API answers "needed" from mainnet; on a fork the account may exist only on the fork, so ask the chain.
  if (phxFork(c.env) && (await accountAndMarkets(c.env, wallet))[0].registered) return c.json({ ready: true, transaction: null });
  const r = await buildRegister(rpcUrl(c.env), wallet);
  if (!r.needed) return c.json({ ready: true, transaction: null });
  const tx = await toWire(rpcOf(c.env), r.instructions, address(wallet), 100_000);
  const id = await saveTx(c.env, userId, "register", tx);
  return c.json({ ready: false, id, transaction: tx });
});

/** Open: enter now (with exit and target on the position) or rest a dip entry on the book (exit and target attached).
 *  Moves just enough USDC from the wallet into the Phoenix account in the same transaction. */
phoenix.post("/phoenix/orders", async (c) => {
  const userId = c.get("userId");
  const wallet = await walletOf(c.env, userId);
  if (!wallet) return c.json({ error: "register your wallet first" }, 400);
  const body = await c.req.json();
  if (!isMarket(body?.sym)) return c.json({ error: "unknown market" }, 422);
  if (Array.isArray(body.targets) && body.targets.length)
    return c.json({ error: "Phoenix takes one target per trade; remove the extra targets" }, 422);
  const [account, markets] = await accountAndMarkets(c.env, wallet);
  if (!account.registered) return c.json({ error: "set up your Phoenix account first", needsSetup: true }, 409);
  const mk = markets.find((m) => m.sym === body.sym);
  if (!mk?.mark) return c.json({ error: "no Phoenix price right now; try again in a moment" }, 503);
  const v = validateOrder(body, mk.mark, PHOENIX);
  if (!v.ok) return c.json({ error: v.error }, 422);
  const o = v.order;
  // One trade per market: Phoenix nets a market into a single position, and its exit and target cover all of it.
  if (account.positions.some((p) => p.sym === o.sym))
    return c.json({ error: `you already have a ${o.sym} trade on Phoenix; close it first` }, 409);
  if (account.orders.some((p) => p.sym === o.sym))
    return c.json({ error: `you already have a ${o.sym} order waiting for a dip; cancel it first` }, 409);
  const depositUsd = Math.max(0, Math.ceil((o.collUsd - account.withdrawable) * 100) / 100);
  const built = await buildOpen(rpcUrl(c.env), {
    authority: wallet,
    sym: o.sym as MarketSym,
    dir: o.dir,
    sizeUsd: o.sizeUsd,
    depositUsd,
    price: o.dip?.entry ?? mk.mark,
    entryMode: o.dip ? "dip" : "now",
    slippage: PHX_SLIPPAGE.open,
    stop: o.stop,
    target: o.target,
  });
  const tx = await toWire(rpcOf(c.env), built.instructions, await feePayerFor(c.env, address(wallet)), built.cu);
  const id = await saveTx(c.env, userId, "open", tx, {
    idemKey: o.idemKey,
    market: o.sym,
    dir: o.dir,
    details: { ...o, depositUsd, units: built.units, price: mk.mark },
  });
  return c.json({ id, transaction: tx, depositUsd, units: built.units, mark: mk.mark });
});

/** Close a position now (reduce-only, at most PHX_SLIPPAGE.close from Phoenix's mark). */
phoenix.post("/phoenix/positions/:sym/close", async (c) => {
  const userId = c.get("userId");
  const wallet = (await walletOf(c.env, userId))!;
  const sym = c.req.param("sym");
  const [account, markets] = await accountAndMarkets(c.env, wallet);
  const p = account.positions.find((q) => q.sym === sym);
  const mark = markets.find((m) => m.sym === sym)?.mark;
  if (!p) return c.json({ error: "no open trade on this market" }, 404);
  if (!mark) return c.json({ error: "no Phoenix price right now; try again in a moment" }, 503);
  const built = await buildClose(rpcUrl(c.env), {
    authority: wallet,
    sym,
    dir: p.dir,
    size: p.size,
    price: mark,
    slippage: PHX_SLIPPAGE.close,
  });
  const tx = await toWire(rpcOf(c.env), built.instructions, await feePayerFor(c.env, address(wallet)), built.cu);
  const id = await saveTx(c.env, userId, "close", tx, { market: sym, dir: p.dir, details: { size: p.size, mark } });
  return c.json({ id, transaction: tx, slippage: PHX_SLIPPAGE.close, mark });
});

/** Cancel a waiting dip entry (every resting order on that market, with what's attached to it). */
phoenix.post("/phoenix/orders/:sym/cancel", async (c) => {
  const userId = c.get("userId");
  const wallet = (await walletOf(c.env, userId))!;
  const sym = c.req.param("sym");
  if (!isMarket(sym)) return c.json({ error: "unknown market" }, 422);
  const built = await buildCancel(rpcUrl(c.env), { authority: wallet, sym });
  const tx = await toWire(rpcOf(c.env), built.instructions, await feePayerFor(c.env, address(wallet)), built.cu);
  const id = await saveTx(c.env, userId, "cancel", tx, { market: sym });
  return c.json({ id, transaction: tx });
});

/** Move USDC from the Phoenix account back to the wallet (default: everything withdrawable). */
phoenix.post("/phoenix/withdraw", async (c) => {
  const userId = c.get("userId");
  const wallet = (await walletOf(c.env, userId))!;
  const body = await c.req.json<{ usd?: number }>().catch(() => ({}) as { usd?: number });
  const [account] = await accountAndMarkets(c.env, wallet);
  const usd = Math.floor(Math.min(body.usd ?? account.withdrawable, account.withdrawable) * 1e6) / 1e6;
  if (!(usd > 0)) return c.json({ error: "nothing to withdraw" }, 422);
  const built = await buildWithdraw(rpcUrl(c.env), { authority: wallet, usd });
  const tx = await toWire(rpcOf(c.env), built.instructions, await feePayerFor(c.env, address(wallet)), built.cu);
  const id = await saveTx(c.env, userId, "withdraw", tx, { details: { usd } });
  return c.json({ id, transaction: tx, usd });
});

/** Send a wallet-signed transaction we prepared. Sign-up goes through Phoenix (its onboarder co-signs);
 *  everything else goes through our relay. */
phoenix.post("/phoenix/tx/:id/submit", async (c) => {
  const userId = c.get("userId");
  const row = await c.env.DB.prepare("SELECT * FROM phx_txs WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), userId)
    .first<Record<string, any>>();
  if (!row) return c.json({ error: "transaction not found" }, 404);
  if (row.state === "sent") return c.json({ signature: row.tx_sig }); // duplicate submit: no-op
  const wallet = (await walletOf(c.env, userId))!;
  const { transaction } = await c.req.json<{ transaction: string }>();
  let sig: string;
  if (row.kind === "register") {
    // Same checks as the relay: our exact message, signed by this wallet.
    let tx: ReturnType<ReturnType<typeof getTransactionDecoder>["decode"]>;
    try {
      tx = getTransactionDecoder().decode(new Uint8Array(getBase64Encoder().encode(transaction)));
    } catch {
      return c.json({ error: "transaction must be a base64 Solana transaction" }, 400);
    }
    if ((await sha256hex(new Uint8Array(tx.messageBytes))) !== row.msg_hash)
      return c.json({ error: "this transaction doesn't match the one we prepared; start again" }, 409);
    if (!tx.signatures[address(wallet)]) return c.json({ error: "your wallet hasn't signed this transaction" }, 422);
    try {
      sig = phxFork(c.env)
        ? // Fork: no onboarder co-sign; surfpool skips signature checks.
          await rpcOf(c.env)
            .sendTransaction(transaction as never, { encoding: "base64" })
            .send()
        : (await sendRegister(rpcUrl(c.env), wallet, transaction)).signature;
    } catch (e) {
      const msg = (e as Error).message;
      await c.env.DB.prepare("UPDATE phx_txs SET state = 'failed', error = ?, updated_at = unixepoch() WHERE id = ?")
        .bind(msg, row.id)
        .run();
      return c.json(
        {
          error: /lamports|insufficient/i.test(msg)
            ? "your wallet needs a little SOL (about 0.01) for the Phoenix account"
            : `Phoenix sign-up failed: ${msg}`,
        },
        422,
      );
    }
  } else {
    const r = await relay(c.env, userId, wallet, transaction, row.msg_hash);
    if (!r.ok) {
      await c.env.DB.prepare("UPDATE phx_txs SET state = 'failed', error = ?, updated_at = unixepoch() WHERE id = ?")
        .bind(r.error, row.id)
        .run();
      return c.json({ error: r.error, logs: r.logs }, r.status);
    }
    sig = r.signature;
  }
  await c.env.DB.prepare("UPDATE phx_txs SET state = 'sent', tx_sig = ?, updated_at = unixepoch() WHERE id = ?")
    .bind(sig, row.id)
    .run();
  return c.json({ signature: sig });
});

/** Whether a sent transaction has landed (confirmed) or failed on chain. */
phoenix.get("/phoenix/tx/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT id, kind, state, tx_sig, error FROM phx_txs WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), c.get("userId"))
    .first<Record<string, any>>();
  if (!row) return c.json({ error: "transaction not found" }, 404);
  let landed: "pending" | "confirmed" | "failed" | null = null;
  if (row.state === "sent" && row.tx_sig && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(row.tx_sig)) {
    const s = await rpcOf(c.env)
      .getSignatureStatuses([row.tx_sig as never])
      .send();
    const v = s.value[0];
    landed = !v ? "pending" : v.err ? "failed" : v.confirmationStatus === "processed" ? "pending" : "confirmed";
  }
  return c.json({ id: row.id, kind: row.kind, state: row.state, signature: row.tx_sig, error: row.error, landed });
});
