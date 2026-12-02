/* Proof that a wallet address belongs to the signed-in Privy user. The client only tells us which address it wants
   bound; we accept it only if Privy's own record of that user lists it as their Privy embedded Solana wallet.
   Uses Privy's server API (app id + app secret, Basic auth). Fails closed: no secret, no binding. */
import type { Env } from "./env";

const PRIVY_API = "https://auth.privy.io/api/v1";

interface LinkedAccount {
  type?: string;
  address?: string;
  chain_type?: string;
  wallet_client_type?: string;
}

export type WalletCheck = { ok: true } | { ok: false; status: 403 | 503; error: string };

/** Test-only escape hatch for the local end-to-end script, which binds a real third-party wallet read-only.
 *  Needs BOTH the explicit flag and the e2e app id, so a stray variable in production can't disable the check. */
const e2eBypass = (env: Env) => env.INSECURE_SKIP_WALLET_CHECK === "e2e" && env.PRIVY_APP_ID === "e2e_app";

export async function verifyWalletOwnership(
  env: Env,
  userId: string,
  wallet: string,
  fetcher: typeof fetch = fetch,
): Promise<WalletCheck> {
  if (e2eBypass(env)) return { ok: true };
  if (!env.PRIVY_APP_ID || !env.PRIVY_APP_SECRET)
    return { ok: false, status: 503, error: "wallet verification is not configured" };
  let accounts: LinkedAccount[];
  try {
    const r = await fetcher(`${PRIVY_API}/users/${encodeURIComponent(userId)}`, {
      headers: {
        authorization: `Basic ${btoa(`${env.PRIVY_APP_ID}:${env.PRIVY_APP_SECRET}`)}`,
        "privy-app-id": env.PRIVY_APP_ID,
      },
    });
    if (!r.ok) return { ok: false, status: 503, error: "could not confirm your wallet with the sign-in provider; try again" };
    accounts = ((await r.json()) as { linked_accounts?: LinkedAccount[] }).linked_accounts ?? [];
  } catch {
    return { ok: false, status: 503, error: "could not confirm your wallet with the sign-in provider; try again" };
  }
  const owned = accounts.some(
    (a) => a.type === "wallet" && a.chain_type === "solana" && a.wallet_client_type === "privy" && a.address === wallet,
  );
  return owned ? { ok: true } : { ok: false, status: 403, error: "this wallet isn't your easy.perp wallet" };
}
