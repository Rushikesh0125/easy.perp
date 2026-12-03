/* Earn: staking USDC in the funding vault.
   - GET  /vault/stats            public: size, cap, reserved for traders, today's payouts, share price, yield estimate
   - GET  /vault/me               signed in: your stake (value, pending withdrawal) and wallet USDC
   - POST /vault/tx               signed in: build deposit / request / cancel / complete; returns the unsigned tx
   - POST /vault/tx/:id/submit    relays it only if it is exactly the transaction we built (message-hash match)
   Every transaction is signed by the user's own wallet; the server never holds stake keys. */
import { toWire } from "@easyperp/jupiter";
import {
  assetsForShares,
  cancelWithdrawIx,
  completeWithdrawIx,
  depositIx,
  fetchMaybeStake,
  fetchVault,
  findStakePda,
  findVaultPda,
  requestWithdrawIx,
  sharePrice,
  sharesForAssets,
  usdcAta,
  vaultNav,
  WITHDRAW_COOLDOWN_SEC,
} from "@easyperp/vault";
import { type Address, address, createNoopSigner, type Instruction } from "@solana/kit";
import { Hono } from "hono";
import type { AuthVars } from "./auth";
import type { Env } from "./env";
import { feePayerFor, messageHashOfWire, relay, rpcOf } from "./live/chain";
import { chainNowSec, vaultEnabled } from "./vault";

type Ctx = { Bindings: Env; Variables: AuthVars };
const DAY = 86_400;

/** Annualised yield from share-price history: the oldest snapshot in the last 7 days that is at least a day old. */
export function aprFrom(snaps: { ts: number; price: number }[], nowSec: number, priceNow: number) {
  const base = snaps
    .filter((s) => s.ts >= nowSec - 7 * DAY && nowSec - s.ts >= DAY && s.price > 0)
    .sort((a, b) => a.ts - b.ts)[0];
  if (!base) return null;
  const dt = nowSec - base.ts;
  return { apr: (priceNow / base.price - 1) * ((365 * DAY) / dt), days: dt / DAY };
}

async function loadVault(env: Env) {
  const rpc = rpcOf(env);
  const [addr] = await findVaultPda();
  const v = (await fetchVault(rpc, addr)).data;
  return { rpc, v, nav: vaultNav(v) };
}

/** Public stats. Records an hourly share-price snapshot as a side effect (for the yield estimate). */
export async function vaultStats(env: Env) {
  if (!vaultEnabled(env)) return { enabled: false as const };
  const { v, nav } = await loadVault(env);
  const now = Math.floor(Date.now() / 1000);
  const price = sharePrice(nav, v.totalShares);
  const last = await env.DB.prepare("SELECT ts FROM vault_snaps ORDER BY ts DESC LIMIT 1").first<{ ts: number }>();
  if (!last || now - last.ts >= 3600)
    await env.DB.prepare("INSERT OR REPLACE INTO vault_snaps (ts, price, total_assets) VALUES (?, ?, ?)")
      .bind(now, price, Number(v.totalAssets) / 1e6)
      .run();
  const snaps = (
    await env.DB.prepare("SELECT ts, price FROM vault_snaps WHERE ts >= ?")
      .bind(now - 8 * DAY)
      .all<{ ts: number; price: number }>()
  ).results;
  const y = aprFrom(snaps, now, price);
  const usd = (b: bigint) => Number(b) / 1e6;
  return {
    enabled: true as const,
    paused: Number(v.pausedUntil) > now,
    breaker: v.breakerTripped,
    totalAssets: usd(v.totalAssets),
    unvestedFees: usd(v.unvestedFees),
    reserved: usd(v.reserved),
    maxTotalAssets: usd(v.maxTotalAssets),
    paidToday: Number(v.epochId) === Math.floor(now / DAY) ? usd(v.epochPaid) : 0,
    dailyPayoutCap: (usd(v.totalAssets) * v.epochCapBps) / 10_000,
    sharePrice: price,
    apr: y?.apr ?? null,
    aprDays: y?.days ?? null,
    feeBps: v.feeBps,
    stakerSharePct: v.stakerShareBps / 100,
    cooldownDays: WITHDRAW_COOLDOWN_SEC / DAY,
  };
}

async function walletOf(env: Env, userId: string) {
  const r = await env.DB.prepare("SELECT wallet FROM users WHERE privy_id = ?").bind(userId).first<{ wallet: string | null }>();
  return r?.wallet ?? null;
}

export const earn = new Hono<Ctx>();

earn.get("/vault/me", async (c) => {
  if (!vaultEnabled(c.env)) return c.json({ enabled: false });
  const wallet = await walletOf(c.env, c.get("userId"));
  if (!wallet) return c.json({ error: "register your wallet first" }, 400);
  const { rpc, v, nav } = await loadVault(c.env);
  const owner = address(wallet);
  const [stakeAddr] = await findStakePda({ staker: owner });
  const [st, bal, chainNow] = await Promise.all([
    fetchMaybeStake(rpc, stakeAddr),
    rpc
      .getTokenAccountBalance(await usdcAta(owner))
      .send()
      .catch(() => null),
    chainNowSec(c.env).catch(() => Math.floor(Date.now() / 1000)),
  ]);
  const usd = (b: bigint) => Number(b) / 1e6;
  const shares = st.exists ? st.data.shares : 0n;
  const locked = st.exists ? st.data.lockedShares : 0n;
  return c.json({
    enabled: true,
    walletUsdc: Number(bal?.value.amount ?? 0) / 1e6,
    value: usd(assetsForShares(shares, nav, v.totalShares)),
    shareOfVault: v.totalShares > 0n ? Number((shares * 1_000_000n) / v.totalShares) / 1e6 : 0,
    withdrawal:
      locked > 0n && st.exists
        ? {
            valueAtRequest: usd(st.data.valueAtRequest),
            valueNow: usd(assetsForShares(locked, nav, v.totalShares)),
            unlockTs: Number(st.data.unlockTs),
            // The program checks the chain's clock, which can differ from the caller's: count down from it.
            secondsLeft: Math.max(0, Number(st.data.unlockTs) - chainNow),
          }
        : null,
  });
});

earn.post("/vault/tx", async (c) => {
  const userId = c.get("userId");
  const wallet = await walletOf(c.env, userId);
  if (!wallet) return c.json({ error: "register your wallet first" }, 400);
  const body = await c.req.json<{ action: "deposit" | "request" | "cancel" | "complete"; amountUsd?: number }>();
  const owner = address(wallet);
  const staker = createNoopSigner(owner);
  const { rpc, v, nav } = await loadVault(c.env);
  let ix: Instruction;
  if (body.action === "deposit") {
    const amt = Number(body.amountUsd);
    if (!(amt >= 1)) return c.json({ error: "deposit at least $1" }, 422);
    const assets = BigInt(Math.floor(amt * 1e6));
    if (v.totalAssets + assets > v.maxTotalAssets) return c.json({ error: "the vault is full right now" }, 422);
    if (sharesForAssets(assets, nav, v.totalShares) === 0n) return c.json({ error: "amount too small" }, 422);
    ix = await depositIx({ staker, assets });
  } else if (body.action === "request") {
    const st = await fetchMaybeStake(rpc, (await findStakePda({ staker: owner }))[0]);
    if (!st.exists || st.data.shares === 0n) return c.json({ error: "nothing staked" }, 422);
    if (st.data.lockedShares > 0n) return c.json({ error: "a withdrawal is already pending" }, 409);
    let shares = st.data.shares;
    if (body.amountUsd != null) {
      const want = BigInt(Math.floor(Number(body.amountUsd) * 1e6));
      const s = sharesForAssets(want, nav, v.totalShares);
      if (s > 0n && s < shares) shares = s;
    }
    ix = await requestWithdrawIx({ staker, shares });
  } else if (body.action === "cancel") ix = await cancelWithdrawIx({ staker });
  else if (body.action === "complete") ix = await completeWithdrawIx({ staker });
  else return c.json({ error: "unknown action" }, 400);
  const tx = await toWire(rpc, [ix], await feePayerFor(c.env, owner), 120_000);
  const id = `vtx_${crypto.randomUUID()}`;
  await c.env.DB.prepare("INSERT INTO vault_txs (id, user_id, kind, msg_hash) VALUES (?, ?, ?, ?)")
    .bind(id, userId, body.action, await messageHashOfWire(tx))
    .run();
  return c.json({ id, transaction: tx });
});

earn.post("/vault/tx/:id/submit", async (c) => {
  const userId = c.get("userId");
  const row = await c.env.DB.prepare("SELECT * FROM vault_txs WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), userId)
    .first<{ msg_hash: string; kind: string }>();
  if (!row) return c.json({ error: "transaction not found; start again" }, 404);
  const wallet = (await walletOf(c.env, userId))!;
  const { transaction } = await c.req.json<{ transaction: string }>();
  const r = await relay(c.env, userId, wallet as Address, transaction, row.msg_hash);
  if (!r.ok) return c.json({ error: r.error, logs: r.logs }, r.status);
  await c.env.DB.prepare("DELETE FROM vault_txs WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ signature: r.signature, kind: row.kind });
});
