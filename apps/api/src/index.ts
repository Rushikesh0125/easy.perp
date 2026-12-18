import { calc, isTrade, JUPITER, MARKET_LIST, MARKETS, type TradeInput } from "@easyperp/core";
import { address, isAddress } from "@solana/kit";
import { Hono } from "hono";
import { ai } from "./ai/route";
import { type AuthVars, requireAuth } from "./auth";
import { daily } from "./daily";
import { earn, vaultStats } from "./earn";
import type { Env } from "./env";
import { fork, isFork, onForkSignIn } from "./fork";
import { getPrices, rpcOf, walletUsdcOf } from "./live/chain";
import { marketStatus } from "./live/health";
import { phoenix } from "./live/phoenix";
import { live } from "./live/routes";
import { configureMarketData } from "./market/config";
import { cachedCandleSet, GRANULARITY_HOURS, PRODUCTS } from "./market/feed";
import { funding } from "./market/funding";
import { predict } from "./predict";
import { socialAuthed, socialPublic } from "./social";
import { vaultInfo } from "./vault";
import { verifyWalletOwnership } from "./wallet";
import { externalWalletsOn, linkWallet, unlinkWallet } from "./walletLink";

export type { Env };

const app = new Hono<{ Bindings: Env; Variables: AuthVars }>().basePath("/api");

app.use("*", async (c, next) => {
  configureMarketData(c.env);
  await next();
});

// Return JSON errors in plain words. Details go to the logs, never to the screen.
app.onError((err, c) => {
  const msg = String((err as Error)?.message ?? err);
  console.error(err);
  if (/HTTP error \((403|429|5\d\d)\)|fetch failed|network/i.test(msg))
    return c.json({ error: "We're having trouble reaching the network. Your money is safe. Try again in a moment." }, 502);
  return c.json({ error: "Something went wrong on our side. Your money is safe. Try again in a moment." }, 500);
});

app.get("/health", (c) =>
  c.json({
    ok: true,
    venue: c.env.VENUE,
    network: isFork(c.env) ? "test" : "main",
    auth: !!(c.env.PRIVY_APP_ID && c.env.PRIVY_VERIFICATION_KEY),
    sponsor: !!c.env.FEE_PAYER_KEY,
    time: new Date().toISOString(),
  }),
);

/** Market list with the venue parameters the client sizes trades with. Simulated until Phase 5. */
app.get("/markets", (c) => c.json({ venue: JUPITER, markets: MARKET_LIST.map(({ hist: _h, ...m }) => m) }));

app.route("/", ai);
app.route("/", socialPublic);
app.route("/", socialAuthed);
app.route("/", daily);
app.route("/", predict);

/** Funding vault facts for the app (fee, cap, window), or { enabled: false }. Cached by the client. */
app.get("/vault", async (c) => c.json(await vaultInfo(c.env).catch(() => ({ enabled: false as const }))));
/** Earn: the vault's size, reserved money, payouts and yield estimate (public). */
app.get("/vault/stats", async (c) =>
  c.json(
    await vaultStats(c.env).catch((e) => {
      console.error("vault stats", e);
      return { enabled: false as const };
    }),
  ),
);

/** Can each market take a new trade right now (paused, busy, room per direction)? Polled by the trade panel. */
app.get("/status", async (c) => {
  const prices = await getPrices(c.env).catch(() => null);
  if (!prices) return c.json({ prices: false, markets: null });
  const markets = await marketStatus(c.env, prices).catch((e) => {
    console.error("market status", e);
    return null;
  });
  return c.json({ prices: true, markets }, 200, { "cache-control": "public, max-age=5" });
});

/** Live mark prices for SOL, ETH and BTC (Jupiter price API). */
app.get("/prices", async (c) => c.json({ prices: await getPrices(c.env) }));

/** Recent candles (CoinGecko Solana pool OHLCV, else Coinbase/Kraken/Binance), edge-cached. `source` names the provider. */
app.get("/candles/:sym", async (c) => {
  const sym = c.req.param("sym").toUpperCase();
  if (!PRODUCTS[sym]) return c.json({ error: "unknown market" }, 400);
  const g = Number(c.req.query("g") ?? 900);
  if (!GRANULARITY_HOURS[g]) return c.json({ error: "g must be 60, 300, 900, 3600 or 86400" }, 400);
  const { source, candles } = await cachedCandleSet(sym, g);
  return c.json({ sym, g, source, candles }, 200, {
    "cache-control": "public, max-age=10",
  });
});

app.route("/", funding);

/** Live price stream (WebSocket) from the MarketFeed Durable Object. */
app.get("/stream", async (c) => {
  const ns = c.env.MARKET_FEED;
  if (!ns) return c.json({ error: "stream not configured" }, 503);
  return ns.get(ns.idFromName("all")).fetch(c.req.raw) as unknown as Promise<Response>;
});

/** Server-side quote: the same core math the client runs, so numbers can be checked before submit. */
app.post("/quote", async (c) => {
  const body = await c.req.json<Omit<TradeInput, "m" | "venue"> & { sym: string }>();
  const m = MARKETS[body.sym];
  if (!m) return c.json({ error: "unknown market" }, 400);
  const r = calc({ ...body, m, venue: JUPITER });
  if (!isTrade(r)) return c.json({ error: r ? "too flat" : "no drawn trade" }, 422);
  const { path: _p, ...trade } = r;
  return c.json({ trade });
});

/* ---------- signed-in routes ---------- */
const authed = new Hono<{ Bindings: Env; Variables: AuthVars }>();
authed.use("*", requireAuth);

/** Registers the signed-in user and their embedded Solana wallet. The wallet is bound once per user, only after
 *  Privy confirms it is this user's embedded wallet, and a wallet can belong to one account only. */
authed.post("/me", async (c) => {
  const { wallet } = await c.req.json<{ wallet?: string }>();
  if (!wallet || !isAddress(wallet)) return c.json({ error: "wallet address required" }, 400);
  const id = c.get("userId");
  const row = await c.env.DB.prepare("SELECT wallet, embedded_wallet, wallet_kind FROM users WHERE privy_id = ?")
    .bind(id)
    .first<{ wallet: string | null; embedded_wallet: string | null; wallet_kind: string }>();
  // `wallet` here is always the Privy embedded wallet; the trading wallet may be a linked outside one.
  const embedded = row?.embedded_wallet ?? row?.wallet;
  const me = () => ({
    id,
    wallet: row?.wallet ?? wallet,
    kind: row?.wallet_kind ?? "embedded",
    embedded: wallet,
    external: externalWalletsOn(c.env),
  });
  if (embedded && embedded !== wallet) return c.json({ error: "this account is bound to a different wallet" }, 409);
  if (embedded === wallet) return c.json({ ...me(), ...(await onForkSignIn(c.env, me().wallet)) });
  const taken = await c.env.DB.prepare("SELECT privy_id FROM users WHERE wallet = ? AND privy_id != ?")
    .bind(wallet, id)
    .first<{ privy_id: string }>();
  if (taken) return c.json({ error: "this wallet belongs to another account" }, 409);
  const check = await verifyWalletOwnership(c.env, id, wallet);
  if (!check.ok) return c.json({ error: check.error }, check.status);
  await c.env.DB.prepare(
    `INSERT INTO users (id, privy_id, wallet, embedded_wallet) VALUES (?1, ?1, ?2, ?2)
     ON CONFLICT(privy_id) DO UPDATE SET wallet = excluded.wallet, embedded_wallet = excluded.wallet, wallet_kind = 'embedded'`,
  )
    .bind(id, wallet)
    .run();
  return c.json({
    id,
    wallet,
    kind: "embedded",
    embedded: wallet,
    external: externalWalletsOn(c.env),
    ...(await onForkSignIn(c.env, wallet)),
  });
});

/** Trade from an outside wallet instead (EXTERNAL_WALLETS=1): proven by a signed message, see walletLink.ts. */
authed.put("/me/wallet", async (c) => {
  const r = await linkWallet(c.env, c.get("userId"), await c.req.json().catch(() => ({})));
  return r.ok ? c.json(r) : c.json({ error: r.error }, r.status);
});
authed.delete("/me/wallet", async (c) => {
  const r = await unlinkWallet(c.env, c.get("userId"));
  return r.ok ? c.json(r) : c.json({ error: r.error }, r.status);
});

/** SOL and USDC balances of the user's wallet, via our RPC (keeps the RPC key server-side). */
authed.get("/balances", async (c) => {
  const row = await c.env.DB.prepare("SELECT wallet FROM users WHERE privy_id = ?")
    .bind(c.get("userId"))
    .first<{ wallet: string }>();
  if (!row?.wallet) return c.json({ error: "register your wallet first" }, 400);
  const owner = address(row.wallet);
  const [sol, usdc] = await Promise.all([rpcOf(c.env).getBalance(owner).send(), walletUsdcOf(c.env, owner)]);
  return c.json({ wallet: row.wallet, sol: Number(sol.value) / 1e9, usdc });
});

// No generic "co-sign this transaction" route: the fee payer only signs transactions the server built itself,
// through relay() in live/chain.ts (exact message-hash match, sponsor policy, atomic budget).

authed.route("/", live);
authed.route("/", phoenix);
authed.route("/", earn);
authed.route("/", fork);
app.route("/", authed);

export { OrderWatch } from "./live/watch";
export { MarketFeed } from "./market/feed";
export default app;
