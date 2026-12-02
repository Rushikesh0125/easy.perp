/* Privy access-token verification (ES256 JWT). Uses the verification key from the Privy dashboard
   (Configuration → App settings), stored as the PRIVY_VERIFICATION_KEY secret in PEM form. */
import type { MiddlewareHandler } from "hono";
import { importSPKI, jwtVerify } from "jose";

type VerifyKey = Awaited<ReturnType<typeof importSPKI>>;

import type { Env } from "./env";

let cached: { pem: string; key: VerifyKey } | null = null;
async function key(pem: string) {
  if (cached?.pem !== pem) cached = { pem, key: await importSPKI(pem.replace(/\\n/g, "\n"), "ES256") };
  return cached.key;
}

export async function verifyPrivyToken(token: string, env: Env) {
  if (!env.PRIVY_APP_ID || !env.PRIVY_VERIFICATION_KEY) throw new Error("auth not configured");
  const { payload } = await jwtVerify(token, await key(env.PRIVY_VERIFICATION_KEY), {
    issuer: "privy.io",
    audience: env.PRIVY_APP_ID,
  });
  if (!payload.sub?.startsWith("did:privy:")) throw new Error("bad subject");
  return { userId: payload.sub, sessionId: payload.sid as string | undefined };
}

export type AuthVars = { userId: string };

/** Requires `Authorization: Bearer <privy access token>`. */
export const requireAuth: MiddlewareHandler<{ Bindings: Env; Variables: AuthVars }> = async (c, next) => {
  const h = c.req.header("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) return c.json({ error: "sign in required" }, 401);
  try {
    const { userId } = await verifyPrivyToken(token, c.env);
    c.set("userId", userId);
  } catch (e) {
    const msg = (e as Error).message;
    return c.json(
      { error: msg === "auth not configured" ? msg : "invalid or expired session" },
      msg === "auth not configured" ? 503 : 401,
    );
  }
  await next();
};
