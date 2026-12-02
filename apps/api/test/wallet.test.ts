import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { verifyWalletOwnership } from "../src/wallet";

const W = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const OTHER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const base: Env = { DB: {} as Env["DB"], VENUE: "jupiter", PRIVY_APP_ID: "app_1", PRIVY_APP_SECRET: "sec_1" };
const privy = (accounts: unknown[], status = 200) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ id: "did:privy:abc", linked_accounts: accounts }), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
};
const embedded = (address: string) => ({ type: "wallet", chain_type: "solana", wallet_client_type: "privy", address });

describe("verifyWalletOwnership", () => {
  it("accepts the user's own Privy embedded Solana wallet, asking Privy with app credentials", async () => {
    const { f, calls } = privy([{ type: "email", address: "a@b.c" }, embedded(W)]);
    expect(await verifyWalletOwnership(base, "did:privy:abc", W, f)).toEqual({ ok: true });
    expect(calls[0]!.url).toBe("https://auth.privy.io/api/v1/users/did%3Aprivy%3Aabc");
    const h = calls[0]!.init!.headers as Record<string, string>;
    expect(h.authorization).toBe(`Basic ${btoa("app_1:sec_1")}`);
    expect(h["privy-app-id"]).toBe("app_1");
  });

  it("refuses a wallet the user doesn't own", async () => {
    const { f } = privy([embedded(OTHER)]);
    expect(await verifyWalletOwnership(base, "did:privy:abc", W, f)).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses an external wallet or another chain, even with the same address", async () => {
    const { f } = privy([
      { type: "wallet", chain_type: "solana", wallet_client_type: "phantom", address: W },
      { type: "wallet", chain_type: "ethereum", wallet_client_type: "privy", address: W },
    ]);
    expect(await verifyWalletOwnership(base, "did:privy:abc", W, f)).toMatchObject({ ok: false, status: 403 });
  });

  it("fails closed when Privy errors, is unreachable, or isn't configured", async () => {
    expect(await verifyWalletOwnership(base, "did:privy:abc", W, privy([embedded(W)], 500).f)).toMatchObject({ ok: false, status: 503 });
    const boom = (async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect(await verifyWalletOwnership(base, "did:privy:abc", W, boom)).toMatchObject({ ok: false, status: 503 });
    expect(await verifyWalletOwnership({ ...base, PRIVY_APP_SECRET: undefined }, "did:privy:abc", W, privy([embedded(W)]).f)).toMatchObject({
      ok: false,
      status: 503,
    });
  });

  it("only skips the check for the local e2e app, never from the flag alone", async () => {
    const none = privy([]).f;
    expect(await verifyWalletOwnership({ ...base, INSECURE_SKIP_WALLET_CHECK: "e2e" }, "u", W, none)).toMatchObject({ ok: false });
    expect(
      await verifyWalletOwnership({ ...base, PRIVY_APP_ID: "e2e_app", INSECURE_SKIP_WALLET_CHECK: "e2e" }, "u", W, none),
    ).toEqual({ ok: true });
    expect(await verifyWalletOwnership({ ...base, PRIVY_APP_ID: "e2e_app" }, "u", W, none)).toMatchObject({ ok: false });
  });
});
