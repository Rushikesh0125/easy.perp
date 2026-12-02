/* Daily Chart contest. One per UTC day: draw SOL from 12:00 to 16:00 UTC relative to the 12:00 price, change it
   until 12:00, scored after 16:05 against Coinbase 15-minute closes that the server reads itself.
   Settling is lazy (the first request after the window) and idempotent: the scores are deterministic, and the
   results row is written last with INSERT OR IGNORE. */
import {
  actualFromCandles,
  type Candle,
  checkDailyShape,
  DAILY,
  type DailyShape,
  dailyTimes,
  entryDay,
  latestDay,
  lockPriceFrom,
  rankDaily,
  scoreDaily,
} from "@easyperp/core";
import { Hono } from "hono";
import { type AuthVars, requireAuth, verifyPrivyToken } from "./auth";
import type { Env } from "./env";
import { cachedCandles, fetchCandleRange } from "./market/candles";
import { ensureHandle } from "./social";

/** Where candles come from (swapped in tests). */
export interface CandleSource {
  /** Candles covering a contest window. */
  range: (sym: string, startSec: number, endSec: number) => Promise<Candle[]>;
  /** Recent candles, for a contest still playing out. */
  recent: (sym: string) => Promise<Candle[]>;
}
export const coinbaseSource: CandleSource = {
  range: (sym, s, e) => fetchCandleRange(sym, s, e, DAILY.granularity),
  recent: (sym) => cachedCandles(sym, DAILY.granularity),
};

/** Save (or redraw) your entry for the contest that is still open. */
export async function enterDaily(env: Env, userId: string, raw: unknown, now = Date.now()) {
  const chk = checkDailyShape(raw);
  if (!chk.ok) return { ok: false as const, status: 400 as const, error: chk.error };
  const c = entryDay(now);
  await ensureHandle(env, userId);
  await env.DB.prepare(
    `INSERT INTO daily_entries (day, user_id, shape_json) VALUES (?1, ?2, ?3)
     ON CONFLICT(day, user_id) DO UPDATE SET shape_json = excluded.shape_json, updated_at = unixepoch()`,
  )
    .bind(c.day, userId, JSON.stringify(chk.shape))
    .run();
  return { ok: true as const, day: c.day, lockAt: c.lockAt, shape: chk.shape };
}

type EntryRow = {
  user_id: string;
  handle: string | null;
  shape_json: string;
  err: number | null;
  accuracy: number | null;
  rank: number | null;
};

/** Scores every entry of a finished contest and writes the results. Returns false if candles are missing. */
export async function settleDaily(env: Env, day: string, src: CandleSource): Promise<boolean> {
  const done = await env.DB.prepare("SELECT 1 AS x FROM daily_results WHERE day = ?").bind(day).first();
  if (done) return true;
  const { lockAt, endAt } = dailyTimes(day);
  const candles = await src.range(DAILY.sym, lockAt / 1000 - DAILY.granularity, endAt / 1000);
  const actual = actualFromCandles(candles, lockAt);
  const lockPrice = lockPriceFrom(candles, lockAt);
  // Need most of the window (a missing candle or two is fine; scoring uses the points that exist).
  if (!actual || !lockPrice || actual.length < 13) return false;
  const rows = await env.DB.prepare("SELECT user_id, shape_json FROM daily_entries WHERE day = ?")
    .bind(day)
    .all<{ user_id: string; shape_json: string }>();
  const ranked = rankDaily(
    rows.results.map((r) => ({ user_id: r.user_id, ...scoreDaily(JSON.parse(r.shape_json) as DailyShape, actual) })),
  );
  const stmts = ranked.map((r) =>
    env.DB.prepare("UPDATE daily_entries SET err = ?, accuracy = ?, rank = ? WHERE day = ? AND user_id = ?").bind(
      r.err,
      r.accuracy,
      r.rank,
      day,
      r.user_id,
    ),
  );
  stmts.push(
    env.DB.prepare(
      "INSERT OR IGNORE INTO daily_results (day, sym, lock_price, actual_json, players) VALUES (?, ?, ?, ?, ?)",
    ).bind(day, DAILY.sym, lockPrice, JSON.stringify(actual), ranked.length),
  );
  await env.DB.batch(stmts);
  return true;
}

/** Everything the Daily Chart screen needs: the open contest (with your drawing) and the latest locked one (live
 *  progress, or results). */
export async function dailyState(env: Env, viewer: string | null, src: CandleSource, now = Date.now()) {
  const open = entryDay(now);
  const latest = latestDay(now);
  const count = async (day: string) =>
    Number(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM daily_entries WHERE day = ?").bind(day).first<{ n: number }>())?.n ?? 0,
    );
  const mine = async (day: string) =>
    viewer
      ? await env.DB.prepare(
          "SELECT e.*, u.handle FROM daily_entries e LEFT JOIN users u ON u.privy_id = e.user_id WHERE day = ? AND user_id = ?",
        )
          .bind(day, viewer)
          .first<EntryRow>()
      : null;

  if (latest.phase === "settled-ready") await settleDaily(env, latest.day, src).catch((e) => console.error("daily settle", e));

  const res = await env.DB.prepare("SELECT * FROM daily_results WHERE day = ?")
    .bind(latest.day)
    .first<{ lock_price: number; actual_json: string; players: number }>();
  const myLatest = await mine(latest.day);
  let actual: DailyShape | null = res ? JSON.parse(res.actual_json) : null;
  let lockPrice: number | null = res?.lock_price ?? null;
  if (!res) {
    const recent = await src.recent(DAILY.sym).catch(() => [] as Candle[]);
    actual = actualFromCandles(recent, latest.lockAt, now);
    lockPrice = lockPriceFrom(recent, latest.lockAt);
  }
  let top: { handle: string; accuracy: number; rank: number; me: boolean }[] = [];
  if (res) {
    const t = await env.DB.prepare(
      `SELECT e.user_id, u.handle, e.accuracy, e.rank FROM daily_entries e LEFT JOIN users u ON u.privy_id = e.user_id
       WHERE e.day = ? AND e.rank IS NOT NULL ORDER BY e.rank, e.user_id LIMIT 10`,
    )
      .bind(latest.day)
      .all<{ user_id: string; handle: string | null; accuracy: number; rank: number }>();
    top = t.results.map((r) => ({ handle: r.handle ?? "trader", accuracy: r.accuracy, rank: r.rank, me: r.user_id === viewer }));
  }
  const myShape = myLatest ? (JSON.parse(myLatest.shape_json) as DailyShape) : null;
  const myOpen = await mine(open.day);
  return {
    sym: DAILY.sym,
    hours: DAILY.hours,
    open: {
      day: open.day,
      lockAt: open.lockAt,
      endAt: open.endAt,
      players: await count(open.day),
      mine: myOpen ? (JSON.parse(myOpen.shape_json) as DailyShape) : null,
    },
    latest: {
      day: latest.day,
      lockAt: latest.lockAt,
      endAt: latest.endAt,
      phase: res ? ("settled" as const) : latest.phase === "live" ? ("live" as const) : ("scoring" as const),
      players: res?.players ?? (await count(latest.day)),
      lockPrice,
      actual,
      top,
      me: myShape
        ? {
            shape: myShape,
            rank: myLatest?.rank ?? null,
            accuracy: myLatest?.accuracy ?? (actual ? scoreDaily(myShape, actual).accuracy : null),
          }
        : null,
    },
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

export const daily = new Hono<Ctx>();
daily.get("/daily", async (c) =>
  c.json(await dailyState(c.env, await viewerOf(c.env, c.req.header("authorization")), coinbaseSource)),
);
daily.post("/daily/entry", requireAuth, async (c) => {
  const body = await c.req.json<{ shape?: unknown }>().catch(() => ({}) as { shape?: unknown });
  const r = await enterDaily(c.env, c.get("userId"), body.shape);
  if (!r.ok) return c.json({ error: r.error }, r.status);
  return c.json(r);
});
