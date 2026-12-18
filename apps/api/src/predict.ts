/* Up/Down prediction markets, off chain: balances, entries and payouts live in D1 (migration 0019). Play money for
   now: every account starts with PLAY_GRANT and can top back up once a day. Settling is lazy and idempotent, like the
   Daily Chart: any request after a market's end + settleDelayMs settles it from 1-minute candles the server reads
   itself, and only the settle attempt that flips the market's status writes payouts (see settle_key). */
import {
  type Candle,
  checkStake,
  marketPrices,
  marketsAt,
  multipliers,
  type Outcome,
  outcomeOf,
  PREDICT,
  type PredictLen,
  type PredictSym,
  parseMarketId,
  type Side,
  settleStakes,
  USD,
} from "@easyperp/core";
import { Hono } from "hono";
import { type AuthVars, requireAuth, verifyPrivyToken } from "./auth";
import type { Env } from "./env";
import { cachedCandles, fetchCandleRange } from "./market/candles";

/** Free play money on a new account, and the level a daily top-up refills to. */
export const PLAY_GRANT = 100 * USD;
const TOPUP_EVERY_MS = 24 * 3_600_000;
/** Give up waiting for prices this long after the end, and refund everyone. */
const VOID_AFTER_MS = 30 * 60_000;
const HOUSE = "__house__";

/** Where 1-minute candles come from (swapped in tests). */
export interface PriceSource {
  range: (sym: string, startSec: number, endSec: number) => Promise<Candle[]>;
  recent: (sym: string) => Promise<Candle[]>;
}
export const candleSource: PriceSource = {
  range: (sym, s, e) => fetchCandleRange(sym, s, e, PREDICT.granularity),
  recent: (sym) => cachedCandles(sym, PREDICT.granularity),
};

/** The user's balance, opening the account with the free grant the first time. */
export async function ensureAccount(env: Env, userId: string, now = Date.now()) {
  const row = await env.DB.prepare("SELECT balance, granted_at FROM pm_accounts WHERE user_id = ?")
    .bind(userId)
    .first<{ balance: number; granted_at: number | null }>();
  if (row) return row;
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO pm_accounts (user_id, balance, granted_at) VALUES (?, ?, ?)").bind(
      userId,
      PLAY_GRANT,
      now,
    ),
    env.DB.prepare("INSERT INTO pm_ledger (user_id, kind, amount) SELECT ?, 'grant', ? WHERE changes() = 1").bind(
      userId,
      PLAY_GRANT,
    ),
  ]);
  return { balance: PLAY_GRANT, granted_at: now };
}

/** Refill play money to PLAY_GRANT, at most once a day. */
export async function topUp(env: Env, userId: string, now = Date.now()) {
  const acct = await ensureAccount(env, userId, now);
  if (acct.balance >= PLAY_GRANT) return { ok: false as const, error: "You already have the full $100." };
  const next = (acct.granted_at ?? 0) + TOPUP_EVERY_MS;
  if (now < next) return { ok: false as const, error: "You can top up once a day.", nextAt: next };
  const add = PLAY_GRANT - acct.balance;
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE pm_accounts SET balance = balance + ?1, granted_at = ?2 WHERE user_id = ?3 AND balance = ?4 AND COALESCE(granted_at, 0) = ?5",
    ).bind(add, now, userId, acct.balance, acct.granted_at ?? 0),
    env.DB.prepare("INSERT INTO pm_ledger (user_id, kind, amount) SELECT ?, 'grant', ? WHERE changes() = 1").bind(userId, add),
  ]);
  const got = await env.DB.prepare("SELECT granted_at FROM pm_accounts WHERE user_id = ?")
    .bind(userId)
    .first<{ granted_at: number }>();
  if (got?.granted_at !== now) return { ok: false as const, error: "Your balance just changed. Try again." };
  return { ok: true as const, balance: PLAY_GRANT };
}

type Fail = { ok: false; status: 400 | 409; error: string };

/** Joins a market that is still open, or adds to your stake on the same side. */
export async function enter(
  env: Env,
  userId: string,
  raw: { market?: unknown; side?: unknown; amount?: unknown },
  now = Date.now(),
) {
  const fail = (status: Fail["status"], error: string): Fail => ({ ok: false, status, error });
  const m = typeof raw.market === "string" ? parseMarketId(raw.market) : null;
  if (!m) return fail(400, "That market doesn't exist.");
  if (m.id !== marketsAt(m.sym, m.len, now).open.id)
    return fail(409, now >= m.lockAt ? "This market has started. Join the next one." : "This market isn't open yet.");
  const side = raw.side;
  if (side !== "up" && side !== "down") return fail(400, "Pick Up or Down.");
  const chk = checkStake(raw.amount);
  if (!chk.ok) return fail(400, `Can't enter: ${chk.error}.`);
  const amount = chk.amount;

  await ensureAccount(env, userId, now);
  const mine = await env.DB.prepare("SELECT side, amount FROM pm_entries WHERE market_id = ? AND user_id = ?")
    .bind(m.id, userId)
    .first<{ side: Side; amount: number }>();
  if (mine && mine.side !== side) return fail(409, `You're already on ${mine.side === "up" ? "Up" : "Down"} in this market.`);
  if ((mine?.amount ?? 0) + amount > PREDICT.maxStake)
    return fail(400, `You can put at most $${PREDICT.maxStake / USD} in one market.`);

  // One transaction: the entry, then the charge and its ledger row only if the entry is on this side. A balance that
  // would go below zero fails the CHECK on pm_accounts and rolls everything back.
  const onSide = "EXISTS (SELECT 1 FROM pm_entries WHERE market_id = ? AND user_id = ? AND side = ?)";
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO pm_markets (id, sym, len, start_at, end_at) VALUES (?, ?, ?, ?, ?)").bind(
        m.id,
        m.sym,
        m.len,
        m.startAt,
        m.endAt,
      ),
      env.DB.prepare(
        `INSERT INTO pm_entries (market_id, user_id, side, amount) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (market_id, user_id) DO UPDATE SET amount = amount + excluded.amount, updated_at = unixepoch() * 1000
         WHERE pm_entries.side = excluded.side`,
      ).bind(m.id, userId, side, amount),
      env.DB.prepare(`UPDATE pm_accounts SET balance = balance - ? WHERE user_id = ? AND ${onSide}`).bind(
        amount,
        userId,
        m.id,
        userId,
        side,
      ),
      env.DB.prepare(`INSERT INTO pm_ledger (user_id, kind, amount, market_id) SELECT ?, 'stake', ?, ? WHERE ${onSide}`).bind(
        userId,
        -amount,
        m.id,
        m.id,
        userId,
        side,
      ),
    ]);
  } catch (e) {
    if (/CHECK constraint/i.test(String((e as Error)?.message)))
      return fail(400, "You don't have enough in your balance for this.");
    throw e;
  }
  // Two requests on opposite sides at once: the second one changed nothing and charged nothing.
  const after = await env.DB.prepare("SELECT side, amount FROM pm_entries WHERE market_id = ? AND user_id = ?")
    .bind(m.id, userId)
    .first<{ side: Side; amount: number }>();
  if (after?.side !== side) return fail(409, "You're already on the other side in this market.");
  return { ok: true as const, market: m.id, side, stake: after.amount };
}

/** Settles one finished market. Returns the outcome, or null to try again later (prices not in yet). */
export async function settleMarket(env: Env, id: string, src: PriceSource, now = Date.now()): Promise<Outcome | null> {
  const m = parseMarketId(id);
  if (!m || now < m.endAt + PREDICT.settleDelayMs) return null;
  const g = PREDICT.granularity;
  const candles = await src.range(m.sym, m.startAt / 1000 - g, m.endAt / 1000).catch((e) => {
    console.warn(`predict candles ${id}: ${(e as Error).message}`);
    return [] as Candle[];
  });
  const prices = marketPrices(candles, m);
  if (!prices && now < m.endAt + VOID_AFTER_MS) return null;

  const rows = await env.DB.prepare("SELECT user_id, side, amount FROM pm_entries WHERE market_id = ?")
    .bind(id)
    .all<{ user_id: string; side: Side; amount: number }>();
  const stakes = rows.results.map((r) => ({ user: r.user_id, side: r.side, amount: r.amount }));
  const up = stakes.filter((s) => s.side === "up").reduce((a, s) => a + s.amount, 0);
  const down = stakes.filter((s) => s.side === "down").reduce((a, s) => a + s.amount, 0);
  const outcome = outcomeOf(prices, up, down);
  const { fee, payouts } = settleStakes(stakes, outcome);
  const key = crypto.randomUUID();
  const mine = "EXISTS (SELECT 1 FROM pm_markets WHERE id = ? AND settle_key = ?)";
  const kind = outcome === "up" || outcome === "down" ? "payout" : "refund";
  const stmts = [
    env.DB.prepare(
      `UPDATE pm_markets SET status = 'settled', outcome = ?, start_price = ?, end_price = ?, up_total = ?, down_total = ?,
       fee = ?, players = ?, settle_key = ?, settled_at = ? WHERE id = ? AND status = 'open'`,
    ).bind(outcome, prices?.start ?? null, prices?.end ?? null, up, down, fee, stakes.length, key, now, id),
  ];
  for (const p of payouts) {
    stmts.push(
      env.DB.prepare(`UPDATE pm_entries SET payout = ? WHERE market_id = ? AND user_id = ? AND ${mine}`).bind(
        p.payout,
        id,
        p.user,
        id,
        key,
      ),
    );
    if (p.payout <= 0) continue;
    stmts.push(
      env.DB.prepare(`UPDATE pm_accounts SET balance = balance + ? WHERE user_id = ? AND ${mine}`).bind(
        p.payout,
        p.user,
        id,
        key,
      ),
      env.DB.prepare(`INSERT INTO pm_ledger (user_id, kind, amount, market_id) SELECT ?, ?, ?, ? WHERE ${mine}`).bind(
        p.user,
        kind,
        p.payout,
        id,
        id,
        key,
      ),
    );
  }
  if (fee > 0)
    stmts.push(
      env.DB.prepare(`INSERT INTO pm_ledger (user_id, kind, amount, market_id) SELECT ?, 'fee', ?, ? WHERE ${mine}`).bind(
        HOUSE,
        fee,
        id,
        id,
        key,
      ),
    );
  await env.DB.batch(stmts);
  return outcome;
}

/** Settles every market that has finished (a few at a time). */
export async function settleDue(env: Env, src: PriceSource, now = Date.now()) {
  const due = await env.DB.prepare("SELECT id FROM pm_markets WHERE status = 'open' AND end_at <= ? ORDER BY end_at LIMIT 10")
    .bind(now - PREDICT.settleDelayMs)
    .all<{ id: string }>();
  for (const { id } of due.results) await settleMarket(env, id, src, now).catch((e) => console.error("predict settle", id, e));
}

type Totals = { up: number; down: number; players: number };

/** Everything the Predict screen needs: each coin and length's open and running market with pot sizes, and, for a
 *  signed-in viewer, their balance, stakes and recent results. */
export async function predictState(env: Env, viewer: string | null, src: PriceSource, now = Date.now()) {
  await settleDue(env, src, now);
  const boards = PREDICT.syms.flatMap((sym) => PREDICT.lengths.map((len) => ({ sym, len, ...marketsAt(sym, len, now) })));
  const ids = boards.flatMap((b) => [b.open.id, b.running.id]);
  const marks = ids.map(() => "?").join(",");
  const agg = await env.DB.prepare(
    `SELECT market_id, side, SUM(amount) AS total, COUNT(*) AS n FROM pm_entries WHERE market_id IN (${marks}) GROUP BY market_id, side`,
  )
    .bind(...ids)
    .all<{ market_id: string; side: Side; total: number; n: number }>();
  const totals = new Map<string, Totals>();
  for (const r of agg.results) {
    const t = totals.get(r.market_id) ?? { up: 0, down: 0, players: 0 };
    t[r.side] = r.total;
    t.players += r.n;
    totals.set(r.market_id, t);
  }
  const mineRows = viewer
    ? (
        await env.DB.prepare(`SELECT market_id, side, amount FROM pm_entries WHERE user_id = ? AND market_id IN (${marks})`)
          .bind(viewer, ...ids)
          .all<{ market_id: string; side: Side; amount: number }>()
      ).results
    : [];
  const mine = new Map(mineRows.map((r) => [r.market_id, { side: r.side, amount: r.amount }]));

  // Start prices of running markets, so the screen can show which side is ahead. Best effort.
  const recent = new Map<string, Candle[]>();
  await Promise.all(PREDICT.syms.map(async (s) => recent.set(s, await src.recent(s).catch(() => [] as Candle[]))));
  const startPrice = (sym: string, startAt: number) => recent.get(sym)?.find((c) => c[0] === startAt / 1000)?.[2] ?? null;

  const view = (m: { id: string; startAt: number; endAt: number; lockAt: number }) => {
    const t = totals.get(m.id) ?? { up: 0, down: 0, players: 0 };
    return { ...m, ...t, pays: multipliers(t.up, t.down), mine: mine.get(m.id) ?? null };
  };

  let me = null;
  if (viewer) {
    const acct = await ensureAccount(env, viewer, now);
    const hist = await env.DB.prepare(
      `SELECT e.market_id, e.side, e.amount, e.payout, m.outcome, m.start_price, m.end_price, m.status, m.end_at
       FROM pm_entries e JOIN pm_markets m ON m.id = e.market_id WHERE e.user_id = ? ORDER BY m.start_at DESC LIMIT 20`,
    )
      .bind(viewer)
      .all<{
        market_id: string;
        side: Side;
        amount: number;
        payout: number | null;
        outcome: Outcome | null;
        start_price: number | null;
        end_price: number | null;
        status: string;
        end_at: number;
      }>();
    const canTopUp = acct.balance < PLAY_GRANT && now >= (acct.granted_at ?? 0) + TOPUP_EVERY_MS;
    me = {
      balance: acct.balance,
      topUpAt: acct.balance < PLAY_GRANT ? Math.max(now, (acct.granted_at ?? 0) + TOPUP_EVERY_MS) : null,
      canTopUp,
      history: hist.results.map((h) => ({
        market: h.market_id,
        side: h.side,
        amount: h.amount,
        payout: h.payout,
        outcome: h.outcome,
        startPrice: h.start_price,
        endPrice: h.end_price,
        settled: h.status === "settled",
        endAt: h.end_at,
      })),
    };
  }

  return {
    money: "play" as const,
    now,
    feeBps: PREDICT.feeBps,
    minStake: PREDICT.minStake,
    maxStake: PREDICT.maxStake,
    boards: boards.map((b) => ({
      sym: b.sym as PredictSym,
      len: b.len as PredictLen,
      open: view(b.open),
      running: { ...view(b.running), startPrice: startPrice(b.sym, b.running.startAt) },
    })),
    me,
  };
}

/* ---------- routes ---------- */
type Ctx = { Bindings: Env; Variables: AuthVars };

async function viewerOf(env: Env, authz: string | undefined) {
  const token = authz?.startsWith("Bearer ") ? authz.slice(7) : "";
  if (!token) return null;
  try {
    return (await verifyPrivyToken(token, env)).userId;
  } catch {
    return null;
  }
}

export const predict = new Hono<Ctx>();
predict.get("/predict", async (c) =>
  c.json(await predictState(c.env, await viewerOf(c.env, c.req.header("authorization")), candleSource)),
);
predict.post("/predict/entry", requireAuth, async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  const r = await enter(c.env, c.get("userId"), body);
  if (!r.ok) return c.json({ error: r.error }, r.status);
  return c.json(r);
});
predict.post("/predict/topup", requireAuth, async (c) => {
  const r = await topUp(c.env, c.get("userId"));
  if (!r.ok) return c.json({ error: r.error }, 409);
  return c.json(r);
});
