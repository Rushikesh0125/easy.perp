/* Test network (NETWORK=fork): the API runs against a Surfpool fork of mainnet instead of mainnet.
   - Test money: every wallet that signs in gets $500 test USDC and 0.1 test SOL, straight away, and can top up from
     Account. Done with Surfpool's cheat calls, which only a fork answers (mainnet RPCs reject the methods).
   - Reset: a fork that restarts is a fresh copy of mainnet, so trades recorded before it no longer exist. The fork
     publishes a boot id; when it changes, the next sign-in clears those trades. */

import { address } from "@solana/kit";
import { Hono } from "hono";
import type { AuthVars } from "./auth";
import type { Env } from "./env";
import { walletUsdcOf } from "./live/chain";

export const TEST_FUNDS = {
  usdc: 500,
  sol: 0.1,
  /** At sign-in, wallets below these get topped back up (also covers a fork that restarted). */
  lowUsdc: 50,
  lowSol: 0.02,
};
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export const isFork = (env: Env) => env.NETWORK === "fork" && !!env.RPC_URL;

async function rpc<T>(env: Env, method: string, params: unknown[]): Promise<T> {
  const r = await fetch(env.RPC_URL!, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await r.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result as T;
}

export async function testBalances(env: Env, wallet: string) {
  const [sol, usdc] = await Promise.all([
    rpc<{ value: number }>(env, "getBalance", [wallet]),
    walletUsdcOf(env, address(wallet)),
  ]);
  return { sol: sol.value / 1e9, usdc };
}

/** Tops a wallet up with test money. "low": only if it is running out (sign-in). "full": up to the full amounts. */
export async function fundTestWallet(env: Env, wallet: string, mode: "low" | "full") {
  if (!isFork(env)) return { funded: false as const };
  const b = await testBalances(env, wallet);
  const needUsdc = mode === "full" ? b.usdc < TEST_FUNDS.usdc : b.usdc < TEST_FUNDS.lowUsdc;
  const needSol = mode === "full" ? b.sol < TEST_FUNDS.sol : b.sol < TEST_FUNDS.lowSol;
  if (needUsdc) await rpc(env, "surfnet_setTokenAccount", [wallet, USDC_MINT, { amount: TEST_FUNDS.usdc * 1e6 }]);
  if (needSol) await rpc(env, "surfnet_setAccount", [wallet, { lamports: TEST_FUNDS.sol * 1e9 }]);
  return { funded: needUsdc || needSol, usdc: needUsdc ? TEST_FUNDS.usdc : b.usdc, sol: needSol ? TEST_FUNDS.sol : b.sol };
}

/** The fork's boot id (changes on every restart), from its stats page next to the RPC. */
async function bootId(env: Env) {
  const u = new URL(env.RPC_URL!);
  u.pathname = `${u.pathname.replace(/\/$/, "")}/stats.json`;
  const j = (await (await fetch(u)).json()) as { bootId?: string };
  return j.bootId ?? null;
}

/** If the fork restarted, clear trades that only existed on the old fork. Users and their wallets stay; their
 *  test money comes back at the next sign-in. */
export async function resetIfForkRestarted(env: Env) {
  if (!isFork(env)) return { reset: false };
  const id = await bootId(env);
  if (!id) return { reset: false };
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'fork_boot_id'").first<{ value: string }>();
  if (row?.value === id) return { reset: false };
  await env.DB.batch([
    ...(row ? ["DELETE FROM receipts", "DELETE FROM positions", "DELETE FROM orders", "DELETE FROM sponsored"] : []).map((q) =>
      env.DB.prepare(q),
    ),
    env.DB.prepare(
      "INSERT INTO meta (key, value) VALUES ('fork_boot_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).bind(id),
  ]);
  if (row) console.log(`fork restarted (${row.value} → ${id}): cleared trades from the old fork`);
  return { reset: !!row };
}

/** At sign-in on the test network: forget trades from a restarted fork, then top the wallet up if it is running low.
 *  Never fails the sign-in; returns `testFunds` (what the wallet holds now) for the welcome message. */
export async function onForkSignIn(env: Env, wallet: string) {
  if (!isFork(env)) return {};
  try {
    await resetIfForkRestarted(env);
    const r = await fundTestWallet(env, wallet, "low");
    return { testFunds: r };
  } catch (e) {
    console.error("test funds at sign-in failed", e);
    return {};
  }
}

/** Signed-in route: "Add test funds" in Account. */
export const fork = new Hono<{ Bindings: Env; Variables: AuthVars }>();
fork.post("/fork/fund", async (c) => {
  if (!isFork(c.env)) return c.json({ error: "Test money is only available on the test network." }, 404);
  const row = await c.env.DB.prepare("SELECT wallet FROM users WHERE privy_id = ?")
    .bind(c.get("userId"))
    .first<{ wallet: string | null }>();
  if (!row?.wallet) return c.json({ error: "Sign in first." }, 400);
  return c.json(await fundTestWallet(c.env, row.wallet, "full"));
});
