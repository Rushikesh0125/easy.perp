/* Outside wallets, behind EXTERNAL_WALLETS=1. The user signs in with Google as usual (Privy embedded wallet), then
   links a Wallet Standard wallet by signing walletLinkMessage. From then on `users.wallet` is that wallet, so every
   trade is built for it and relay() only accepts its signature. Switching is refused while anything is open,
   because open positions and orders belong to the wallet that opened them. */
import { walletLinkFresh, walletLinkMessage } from "@easyperp/core";
import { getBase58Encoder, getBase64Encoder, isAddress } from "@solana/kit";
import type { Env } from "./env";

export const externalWalletsOn = (env: Env) => env.EXTERNAL_WALLETS === "1";

type Fail = { ok: false; status: 400 | 403 | 404 | 409; error: string };
type Row = { wallet: string | null; embedded_wallet: string | null; wallet_kind: string };

async function busy(env: Env, userId: string) {
  const r = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM positions WHERE user_id = ?1 AND state != 'closed')
          + (SELECT COUNT(*) FROM orders WHERE user_id = ?1 AND state IN ('confirm', 'funds', 'submitted', 'waiting')) AS n`,
  )
    .bind(userId)
    .first<{ n: number }>();
  return Number(r?.n ?? 0) > 0;
}

/** Ed25519 check of a wallet's signature over the link message. */
export async function verifyWalletSignature(wallet: string, message: string, signatureB64: string) {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(getBase58Encoder().encode(wallet)),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const sig = new Uint8Array(getBase64Encoder().encode(signatureB64));
    if (sig.length !== 64) return false;
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

export async function linkWallet(
  env: Env,
  userId: string,
  body: { wallet?: unknown; issuedAt?: unknown; signature?: unknown },
  now = Date.now(),
): Promise<{ ok: true; wallet: string; kind: "external" } | Fail> {
  if (!externalWalletsOn(env)) return { ok: false, status: 404, error: "outside wallets are not enabled" };
  const { wallet, issuedAt, signature } = body;
  if (typeof wallet !== "string" || !isAddress(wallet)) return { ok: false, status: 400, error: "wallet address required" };
  if (typeof issuedAt !== "number" || !walletLinkFresh(issuedAt, now))
    return { ok: false, status: 400, error: "this signature is too old; sign again" };
  if (typeof signature !== "string") return { ok: false, status: 400, error: "signature required" };
  const row = await env.DB.prepare("SELECT wallet, embedded_wallet, wallet_kind FROM users WHERE privy_id = ?")
    .bind(userId)
    .first<Row>();
  if (!row?.wallet) return { ok: false, status: 409, error: "finish signing in first" };
  if (row.wallet === wallet) return { ok: true, wallet, kind: "external" };
  if (!(await verifyWalletSignature(wallet, walletLinkMessage(userId, wallet, issuedAt), signature)))
    return { ok: false, status: 403, error: "the signature doesn't match this wallet" };
  if (await busy(env, userId))
    return { ok: false, status: 409, error: "close your open positions and orders before switching wallets" };
  const taken = await env.DB.prepare("SELECT 1 AS x FROM users WHERE (wallet = ?1 OR embedded_wallet = ?1) AND privy_id != ?2")
    .bind(wallet, userId)
    .first();
  if (taken) return { ok: false, status: 409, error: "this wallet belongs to another account" };
  await env.DB.prepare(
    "UPDATE users SET embedded_wallet = COALESCE(embedded_wallet, wallet), wallet = ?, wallet_kind = 'external' WHERE privy_id = ?",
  )
    .bind(wallet, userId)
    .run();
  return { ok: true, wallet, kind: "external" };
}

/** Back to the Google (embedded) wallet. */
export async function unlinkWallet(env: Env, userId: string): Promise<{ ok: true; wallet: string; kind: "embedded" } | Fail> {
  if (!externalWalletsOn(env)) return { ok: false, status: 404, error: "outside wallets are not enabled" };
  const row = await env.DB.prepare("SELECT wallet, embedded_wallet, wallet_kind FROM users WHERE privy_id = ?")
    .bind(userId)
    .first<Row>();
  if (!row?.embedded_wallet) return { ok: false, status: 409, error: "finish signing in first" };
  if (row.wallet_kind === "embedded") return { ok: true, wallet: row.embedded_wallet, kind: "embedded" };
  if (await busy(env, userId))
    return { ok: false, status: 409, error: "close your open positions and orders before switching wallets" };
  await env.DB.prepare("UPDATE users SET wallet = embedded_wallet, wallet_kind = 'embedded' WHERE privy_id = ?")
    .bind(userId)
    .run();
  return { ok: true, wallet: row.embedded_wallet, kind: "embedded" };
}
