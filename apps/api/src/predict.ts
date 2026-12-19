/* Draw-the-line prediction markets, off chain (packages/core/src/predict.ts). Balances, entries and payouts live in
   D1 (migrations 0019, 0020). Play money for now: every account starts with PLAY_GRANT and can top back up once a
   day. Settling is lazy and idempotent, like the Daily Chart: any request after a market's end + settleDelayMs settles
   it from candles the server reads itself, and only the settle attempt that flips the market's status writes payouts
   (see settle_key). */
import {
  barSec,
  type Candle,
  checkLineShape,
  checkStake,
  type LineShape,
  linePath,
  type MarketKey,
  marketsAt,
  medianOf,
  PREDICT,
  type PredictSym,
  parseMarketId,
  scoreLine,
  settleLine,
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

/** Where candles come from (swapped in tests). `g` is the bar size in seconds (60 or 300). */
export interface PriceSource {
  range: (sym: string, startSec: number, endSec: number, g: number) => Promise<Candle[]>;
  recent: (sym: string, g: number) => Promise<Candle[]>;
}
export const candleSource: PriceSource = {
  range: (sym, s, e, g) => fetchCandleRange(sym, s, e, g),
  recent: (sym, g) => cachedCandles(sym, g),
};

/* ---------- balances ---------- */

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

/* ---------- entering ---------- */

type Fail = { ok: false; status: 400 | 409; error: string };
const fail = (status: Fail["status"], error: string): Fail => ({ ok: false, status, error });

/** Enters a market that is still open with a drawing. Enter again to redraw it and, optionally, add to your stake. */
export async function enter(
  env: Env,
  userId: string,
  raw: { market?: unknown; amount?: unknown; shape?: unknown },
  now = Date.now(),
) {
  const m = typeof raw.market === "string" ? parseMarketId(raw.market) : null;
  if (!m) return fail(400, "That market doesn't exist.");
  if (m.id !== marketsAt(m.sym, m.len, now).open.id)
    return fail(409, now >= m.lockAt ? "This market has started. Join the next one." : "This market isn't open yet.");
  const chk = checkLineShape(raw.shape, m.len);
  if (!chk.ok) return fail(400, `Can't enter this drawing: ${chk.error}.`);
  const shape = JSON.stringify(chk.shape);

  await ensureAccount(env, userId, now);
  const mine = await env.DB.prepare("SELECT amount FROM pm_entries WHERE market_id = ? AND user_id = ?")
    .bind(m.id, userId)
    .first<{ amount: number }>();
  // A redraw needs no extra money; a first entry does.
  let amount = 0;
  if (!(mine && (raw.amount === undefined || raw.amount === 0))) {
    const st = checkStake(raw.amount);
    if (!st.ok) return fail(400, `Can't enter: ${st.error}.`);
    amount = st.amount;
  }
  if ((mine?.amount ?? 0) + amount > PREDICT.maxStake)
    return fail(400, `You can put at most $${PREDICT.maxStake / USD} in one market.`);

  // One transaction: the entry, then the charge and its ledger row. A balance that would go below zero fails the
  // CHECK on pm_accounts and rolls everything back.
  const stmts = [
    env.DB.prepare("INSERT OR IGNORE INTO pm_markets (id, type, sym, len, start_at, end_at) VALUES (?, 'line', ?, ?, ?, ?)").bind(
      m.id,
      m.sym,
      m.len,
      m.startAt,
      m.endAt,
    ),
    amount > 0
      ? env.DB.prepare(
          `INSERT INTO pm_entries (market_id, user_id, side, amount, shape_json) VALUES (?1, ?2, 'line', ?3, ?4)
           ON CONFLICT (market_id, user_id) DO UPDATE SET amount = amount + excluded.amount,
             shape_json = excluded.shape_json, updated_at = unixepoch() * 1000`,
        ).bind(m.id, userId, amount, shape)
      : // A redraw: the new row would fail amount > 0 before the upsert could merge it, so update in place.
        env.DB.prepare(
          "UPDATE pm_entries SET shape_json = ?, updated_at = unixepoch() * 1000 WHERE market_id = ? AND user_id = ?",
        ).bind(shape, m.id, userId),
  ];
  if (amount > 0)
    stmts.push(
      env.DB.prepare("UPDATE pm_accounts SET balance = balance - ? WHERE user_id = ?").bind(amount, userId),
      env.DB.prepare("INSERT INTO pm_ledger (user_id, kind, amount, market_id) VALUES (?, 'stake', ?, ?)").bind(
        userId,
        -amount,
        m.id,
      ),
    );
  try {
    await env.DB.batch(stmts);
  } catch (e) {
    if (/CHECK constraint/i.test(String((e as Error)?.message)))
      return fail(400, "You don't have enough in your balance for this.");
    throw e;
  }
  return { ok: true as const, market: m.id, stake: (mine?.amount ?? 0) + amount };
}

/* ---------- settling ---------- */

type EntryRow = { user_id: string; amount: number; shape_json: string | null };
type Payout = { user: string; payout: number; accuracy?: number; rank?: number };

/** Writes a settled market: its row first, then each payout, guarded so only this attempt's writes land. */
async function writeSettlement(
  env: Env,
  id: string,
  market: { outcome: string; start: number | null; end: number | null; actual?: LineShape | null; median?: number | null },
  pot: number,
  fee: number,
  payouts: Payout[],
  refund: boolean,
  now: number,
) {
  const key = crypto.randomUUID();
  const mine = "EXISTS (SELECT 1 FROM pm_markets WHERE id = ? AND settle_key = ?)";
  const stmts = [
    env.DB.prepare(
      `UPDATE pm_markets SET status = 'settled', outcome = ?, start_price = ?, end_price = ?, actual_json = ?, median = ?, pot = ?,
       fee = ?, players = ?, settle_key = ?, settled_at = ? WHERE id = ? AND status = 'open'`,
    ).bind(
      market.outcome,
      market.start,
      market.end,
      market.actual ? JSON.stringify(market.actual) : null,
      market.median ?? null,
      pot,
      fee,
      payouts.length,
      key,
      now,
      id,
    ),
  ];
  for (const p of payouts) {
    stmts.push(
      env.DB.prepare(
        `UPDATE pm_entries SET payout = ?, accuracy = ?, rank = ? WHERE market_id = ? AND user_id = ? AND ${mine}`,
      ).bind(p.payout, p.accuracy ?? null, p.rank ?? null, id, p.user, id, key),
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
        refund ? "refund" : "payout",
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
}

/** Settles one finished market. Returns its outcome, or null to try again later (prices not in yet). */
export async function settleMarket(env: Env, id: string, src: PriceSource, now = Date.now()): Promise<string | null> {
  const m = parseMarketId(id);
  if (!m || now < m.endAt + PREDICT.settleDelayMs) return null;
  const rows = (
    await env.DB.prepare("SELECT user_id, amount, shape_json FROM pm_entries WHERE market_id = ?").bind(id).all<EntryRow>()
  ).results;
  const late = now >= m.endAt + VOID_AFTER_MS;
  if (!rows.length) {
    await writeSettlement(env, id, { outcome: "void", start: null, end: null }, 0, 0, [], true, now);
    return "void";
  }
  const g = barSec(m.len);
  const candles = await src.range(m.sym, m.startAt / 1000 - g, m.endAt / 1000, g).catch((e) => {
    console.warn(`predict candles ${id}: ${(e as Error).message}`);
    return [] as Candle[];
  });
  const real = linePath(candles, m, g);
  const complete = !!real && real.path[real.path.length - 1]!.t >= m.len;
  if (!complete && !late) return null;
  const actual = complete ? real!.path : null;
  const stakes = rows.map((r) => ({
    user: r.user_id,
    amount: r.amount,
    accuracy: actual && r.shape_json ? scoreLine(JSON.parse(r.shape_json) as LineShape, actual, m.len).accuracy : Number.NaN,
  }));
  const r = settleLine(stakes);
  const order = [...stakes].filter((s) => Number.isFinite(s.accuracy)).sort((a, b) => b.accuracy - a.accuracy);
  const rankOf = (acc: number) => (Number.isFinite(acc) ? order.findIndex((s) => s.accuracy === acc) + 1 : undefined);
  const refund = r.fee === 0 && r.payouts.every((p) => p.payout === p.amount);
  const payouts = r.payouts.map((p) => ({
    user: p.user,
    payout: p.payout,
    accuracy: Number.isFinite(p.accuracy) ? p.accuracy : undefined,
    rank: rankOf(p.accuracy),
  }));
  const end = actual && real ? real.start * actual[actual.length - 1]!.r : null;
  await writeSettlement(
    env,
    id,
    { outcome: refund ? "void" : "settled", start: real?.start ?? null, end, actual, median: r.median },
    r.pot,
    r.fee,
    payouts,
    refund,
    now,
  );
  return refund ? "void" : "settled";
}

/** Settles every market that has finished (a few at a time). */
export async function settleDue(env: Env, src: PriceSource, now = Date.now()) {
  const due = await env.DB.prepare("SELECT id FROM pm_markets WHERE status = 'open' AND end_at <= ? ORDER BY end_at LIMIT 12")
    .bind(now - PREDICT.settleDelayMs)
    .all<{ id: string }>();
  for (const { id } of due.results) await settleMarket(env, id, src, now).catch((e) => console.error("predict settle", id, e));
}

/* ---------- the screen's state ---------- */

export type PredictFocus = { sym: PredictSym; lineLen: number };
const DEFAULT_FOCUS: PredictFocus = { sym: "SOL", lineLen: 60 };

/** A short, stable tag for another player (we don't show who they are). */
export function tagOf(userId: string) {
  let h = 2166136261;
  for (const ch of userId) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const A = "ABCDEFGHJKLMNPRSTUVWXYZ";
  h >>>= 0;
  return A[h % A.length]! + A[Math.floor(h / A.length) % A.length]!;
}

/** Reads the screen's focus from query values, falling back to SOL and 1-hour markets. */
export function focusOf(q: { sym?: string; line?: string }): PredictFocus {
  const sym = (PREDICT.syms as readonly string[]).includes(q.sym ?? "") ? (q.sym as PredictSym) : DEFAULT_FOCUS.sym;
  const lineLen = (PREDICT.lineLengths as readonly number[]).includes(Number(q.line)) ? Number(q.line) : DEFAULT_FOCUS.lineLen;
  return { sym, lineLen };
}

/** Everything the Predict screen needs for one coin: recent candles for the chart, the market you can draw and the one
 *  playing out (with the crowd's drawings and standings), and, for a signed-in viewer, their balance and results. */
export async function predictState(
  env: Env,
  viewer: string | null,
  src: PriceSource,
  now = Date.now(),
  focus: PredictFocus = DEFAULT_FOCUS,
) {
  await settleDue(env, src, now);
  const { sym, lineLen } = focus;
  const line = marketsAt(sym, lineLen, now);
  const ids = [line.open.id, line.running.id];

  type Row = { market_id: string; user_id: string; amount: number; shape_json: string | null };
  const rows = (
    await env.DB.prepare("SELECT market_id, user_id, amount, shape_json FROM pm_entries WHERE market_id IN (?, ?)")
      .bind(...ids)
      .all<Row>()
  ).results;
  const of = (id: string) => rows.filter((r) => r.market_id === id);

  // Recent bars for this coin, both sizes: the chart, start prices and live paths. Best effort.
  const recent: Record<number, Candle[]> = { 60: [], 300: [] };
  await Promise.all(
    [60, 300].map(async (g) => {
      recent[g] = await src.recent(sym, g).catch(() => [] as Candle[]);
    }),
  );
  const bars = (m: MarketKey) => recent[barSec(m.len)] ?? [];

  const view = (m: MarketKey, running: boolean) => {
    const list = of(m.id);
    const me = viewer ? list.find((r) => r.user_id === viewer) : undefined;
    const base = {
      id: m.id,
      openAt: m.openAt,
      startAt: m.startAt,
      endAt: m.endAt,
      lockAt: m.lockAt,
      pot: list.reduce((a, r) => a + r.amount, 0),
      players: list.length,
      mine: me ? { amount: me.amount, shape: me.shape_json ? (JSON.parse(me.shape_json) as LineShape) : null } : null,
    };
    if (!running) return { ...base, startPrice: null, actual: null, standing: null, crowd: [], top: [] };
    const entries = list.filter((r) => r.shape_json).map((r) => ({ user: r.user_id, shape: JSON.parse(r.shape_json!) as LineShape }));
    // Once it's running, everyone's drawing is public: it can't be changed any more.
    const crowd = entries.filter((e) => e.user !== viewer).slice(0, 40).map((e) => e.shape);
    const real = linePath(bars(m), m, barSec(m.len), now);
    let standing: { median: number; myAccuracy: number | null; myRank: number | null } | null = null;
    let top: { who: string; accuracy: number; me: boolean; rank: number }[] = [];
    if (real && real.path.length > 1 && entries.length) {
      const scored = entries
        .map((e) => ({ user: e.user, acc: scoreLine(e.shape, real.path, m.len).accuracy }))
        .sort((a, b) => b.acc - a.acc);
      const myAcc = scored.find((s) => s.user === viewer)?.acc ?? null;
      standing = {
        median: medianOf(scored.map((s) => s.acc)),
        myAccuracy: myAcc,
        myRank: myAcc == null ? null : scored.findIndex((s) => s.acc === myAcc) + 1,
      };
      const ranked = scored.map((s, i) => ({
        who: s.user === viewer ? "You" : tagOf(s.user),
        accuracy: s.acc,
        me: s.user === viewer,
        rank: i + 1,
      }));
      top = ranked.slice(0, 5);
      const mine = ranked.find((r) => r.me);
      if (mine && mine.rank > 5) top.push(mine);
    }
    const first = bars(m).find((x) => x[0] === m.startAt / 1000);
    return { ...base, startPrice: real?.start ?? (first ? (first[2] ?? first[1]) : null), actual: real?.path ?? null, standing, crowd, top };
  };

  let me = null;
  if (viewer) {
    const acct = await ensureAccount(env, viewer, now);
    const hist = await env.DB.prepare(
      `SELECT e.market_id, e.amount, e.payout, e.accuracy, e.rank, m.outcome, m.start_price, m.end_price, m.players, m.status, m.end_at
       FROM pm_entries e JOIN pm_markets m ON m.id = e.market_id WHERE e.user_id = ? ORDER BY m.end_at DESC LIMIT 25`,
    )
      .bind(viewer)
      .all<{
        market_id: string;
        amount: number;
        payout: number | null;
        accuracy: number | null;
        rank: number | null;
        outcome: string | null;
        start_price: number | null;
        end_price: number | null;
        players: number | null;
        status: string;
        end_at: number;
      }>();
    me = {
      balance: acct.balance,
      canTopUp: acct.balance < PLAY_GRANT && now >= (acct.granted_at ?? 0) + TOPUP_EVERY_MS,
      topUpAt: acct.balance < PLAY_GRANT ? Math.max(now, (acct.granted_at ?? 0) + TOPUP_EVERY_MS) : null,
      history: hist.results.map((h) => {
        const k = parseMarketId(h.market_id);
        return {
          market: h.market_id,
          sym: k?.sym ?? null,
          len: k?.len ?? null,
          amount: h.amount,
          payout: h.payout,
          accuracy: h.accuracy,
          rank: h.rank,
          players: h.players,
          outcome: h.outcome,
          startPrice: h.start_price,
          endPrice: h.end_price,
          settled: h.status === "settled",
          endAt: h.end_at,
        };
      }),
    };
  }

  const keep = (g: number) => (recent[g] ?? []).slice(-150);
  return {
    money: "play" as const,
    now,
    feeBps: PREDICT.feeBps,
    minLinePlayers: PREDICT.minLinePlayers,
    sym,
    lineLen,
    candles: { 60: keep(60), 300: keep(300) },
    line: { open: view(line.open, false), running: view(line.running, true) },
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
  c.json(
    await predictState(
      c.env,
      await viewerOf(c.env, c.req.header("authorization")),
      candleSource,
      Date.now(),
      focusOf({ sym: c.req.query("sym"), line: c.req.query("line") }),
    ),
  ),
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
