import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { fundTestWallet, isFork, onForkSignIn, TEST_FUNDS } from "../src/fork";

const W = "8Xr3nH9n1oLtBWf5y8qWv9cK3kPjF6mZ2hQ1aT4uYbVd";
const env = (o: Partial<Env> = {}) => ({ NETWORK: "fork", RPC_URL: "https://fork.test/k", VENUE: "jupiter", ...o }) as Env;

/** Fake fork RPC: answers balances, records cheat calls. */
function fakeRpc(sol: number, usdc: number) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_u: string, init?: RequestInit) => {
      const { method, id } = JSON.parse(String(init?.body));
      calls.push(method);
      const result =
        method === "getBalance"
          ? { value: sol * 1e9 }
          : method === "getTokenAccountBalance"
            ? { context: { slot: 1 }, value: { amount: String(usdc * 1e6), decimals: 6, uiAmount: usdc } }
            : {};
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
    }),
  );
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe("test network funding", () => {
  it("is off unless NETWORK=fork with an RPC", () => {
    expect(isFork(env({ NETWORK: undefined }))).toBe(false);
    expect(isFork(env({ RPC_URL: undefined }))).toBe(false);
    expect(isFork(env())).toBe(true);
  });
  it("does nothing on mainnet", async () => {
    const calls = fakeRpc(0, 0);
    expect(await fundTestWallet(env({ NETWORK: undefined }), W, "full")).toEqual({ funded: false });
    expect(calls).toEqual([]);
  });
  it("gives a new wallet $500 and some SOL", async () => {
    const calls = fakeRpc(0, 0);
    expect(await fundTestWallet(env(), W, "low")).toEqual({ funded: true, usdc: TEST_FUNDS.usdc, sol: TEST_FUNDS.sol });
    expect(calls).toContain("surfnet_setTokenAccount");
    expect(calls).toContain("surfnet_setAccount");
  });
  it("leaves a wallet with enough alone at sign-in", async () => {
    const calls = fakeRpc(0.05, 120);
    expect(await fundTestWallet(env(), W, "low")).toEqual({ funded: false, usdc: 120, sol: 0.05 });
    expect(calls.filter((m) => m.startsWith("surfnet_"))).toEqual([]);
  });
  it("tops back up to $500 from Account", async () => {
    const calls = fakeRpc(0.5, 120);
    expect(await fundTestWallet(env(), W, "full")).toEqual({ funded: true, usdc: 500, sol: 0.5 });
    expect(calls.filter((m) => m.startsWith("surfnet_"))).toEqual(["surfnet_setTokenAccount"]);
  });
  it("never fails sign-in when the fork is down", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("fetch failed"))));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await onForkSignIn(env(), W)).toEqual({});
  });
});
