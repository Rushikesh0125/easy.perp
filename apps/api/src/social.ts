/* Crowd: shared trade ideas, takes and the leaderboard.
   - Ideas are drawn shapes relative to the price when posted. The server reads that price itself (p0), validates the
     shape with core's checkIdeaShape, and caps posts per user per hour in one SQL statement.
   - Taking an idea only records who took it; the trade itself goes through the normal order flow.
   - The leaderboard is built from real closed receipts (live trades), ranked by return on risk:
     total net ÷ total collateral, at least MIN_RANKED_TRADES trades. Demo trades never reach the server. */
import {
  checkHandle,
  checkIdeaShape,
  handleFromHash,
  IDEA_REPORT_HIDE,
  IDEA_SYMS,
  type IdeaSym,
  MIN_RANKED_TRADES,
  weekOf,
} from "@easyperp/core";
import { Hono } from "hono";
import { type AuthVars, requireAuth, verifyPrivyToken } from "./auth";
import type { Env } from "./env";
import { getPrices } from "./live/chain";

export const SOCIAL_DEFAULTS = { postsPerHour: 10 };

const hashOf = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

/** The user's handle, generated on first use (pseudonymous, from a hash of the user id). Creates the user row if
 *  needed; never overwrites an existing handle. */
export async function ensureHandle(env: Env, userId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT handle FROM users WHERE privy_id = ?").bind(userId).first<{ handle: string | null }>();
  if (row?.handle) return row.handle;
  const h = await hashOf(userId);
  for (let attempt = 0; attempt < 6; attempt++) {
    const handle = handleFromHash(h, attempt);
    try {
      await env.DB.prepare(
        `INSERT INTO users (id, privy_id, handle) VALUES (?1, ?1, ?2)
         ON CONFLICT(privy_id) DO UPDATE SET handle = excluded.handle WHERE users.handle IS NULL`,
      )
        .bind(userId, handle)
        .run();
    } catch (e) {
      if (/UNIQUE/i.test(String((e as Error).message))) continue; // handle taken by someone else: next variant
      throw e;
    }
    const got = await env.DB.prepare("SELECT handle FROM users WHERE privy_id = ?").bind(userId).first<{ handle: string }>();
    if (got?.handle) return got.handle;
  }
  throw new Error("could not assign a handle");
}

/** Post-or-refuse in one statement: ?8 is the per-user hourly cap, so parallel posts can't overshoot it. */
export const POST_IDEA_SQL = `INSERT INTO ideas (id, user_id, market, dir, shape_json, horizon_h, p0)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
WHERE (SELECT COUNT(*) FROM ideas WHERE user_id = ?2 AND created_at > unixepoch() - 3600) < ?8`;

export type PostResult = { ok: true; id: string; handle: string } | { ok: false; status: 400 | 429 | 503; error: string };

export async function postIdea(
  env: Env,
  userId: string,
  body: { sym?: unknown; dir?: unknown; shape?: unknown },
  p0: number | null,
): Promise<PostResult> {
  const sym = String(body.sym ?? "").toUpperCase();
  if (!IDEA_SYMS.includes(sym as IdeaSym)) return { ok: false, status: 400, error: "unknown market" };
  const chk = checkIdeaShape(body.shape, body.dir);
  if (!chk.ok) return { ok: false, status: 400, error: chk.error };
  if (!(p0 && p0 > 0)) return { ok: false, status: 503, error: "live price unavailable, try again" };
  const handle = await ensureHandle(env, userId);
  const id = `ID-${crypto.randomUUID().slice(0, 8)}`;
  const cap = Number(env.SOCIAL_HOURLY_LIMIT ?? SOCIAL_DEFAULTS.postsPerHour);
  const r = await env.DB.prepare(POST_IDEA_SQL)
    .bind(id, userId, sym, body.dir, JSON.stringify(chk.shape), chk.horizon, p0, cap)
    .run();
  if (r.meta.changes !== 1) return { ok: false, status: 429, error: `up to ${cap} ideas per hour` };
  return { ok: true, id, handle };
}

export interface IdeaOut {
  id: string;
  handle: string;
  sym: string;
  dir: "up" | "down";
  postedAt: number;
  shape: { t: number; r: number }[];
  p0: number;
  takes: number;
  mine: boolean;
  took: boolean;
}

/** Recent ideas (still playing out, or ended less than 12h ago), newest first. `viewer` adds mine/took flags. */
export async function listIdeas(env: Env, viewer: string | null, sym: string | null, limit = 40): Promise<IdeaOut[]> {
  const rows = await env.DB.prepare(
    `SELECT i.id, i.market, i.dir, i.shape_json, i.p0, i.created_at, u.handle,
       (SELECT COUNT(*) FROM idea_takes t WHERE t.idea_id = i.id) AS takes,
       i.user_id = ?1 AS mine,
       EXISTS (SELECT 1 FROM idea_takes t WHERE t.idea_id = i.id AND t.user_id = ?1) AS took
     FROM ideas i LEFT JOIN users u ON u.privy_id = i.user_id
     WHERE i.created_at + i.horizon_h * 3600 > unixepoch() - 43200 AND (?2 IS NULL OR i.market = ?2)
       AND i.deleted_at IS NULL
       AND (SELECT COUNT(*) FROM idea_reports x WHERE x.idea_id = i.id) < ?4
       AND NOT EXISTS (SELECT 1 FROM idea_reports x WHERE x.idea_id = i.id AND x.user_id = ?1)
     ORDER BY i.created_at DESC LIMIT ?3`,
  )
    .bind(viewer ?? "", sym, limit, IDEA_REPORT_HIDE)
    .all<{
      id: string;
      market: string;
      dir: "up" | "down";
      shape_json: string;
      p0: number;
      created_at: number;
      handle: string | null;
      takes: number;
      mine: number;
      took: number;
    }>();
  return rows.results.map((r) => ({
    id: r.id,
    handle: r.handle ?? "trader",
    sym: r.market,
    dir: r.dir,
    postedAt: r.created_at * 1000,
    shape: JSON.parse(r.shape_json),
    p0: r.p0,
    takes: Number(r.takes),
    mine: !!r.mine,
    took: !!r.took,
  }));
}

export type TakeResult = { ok: true; takes: number } | { ok: false; status: 400 | 404; error: string };

/** Records that `userId` took the idea (once per user). Taking your own idea is refused. */
export async function takeIdea(env: Env, userId: string, id: string): Promise<TakeResult> {
  const idea = await env.DB.prepare("SELECT user_id FROM ideas WHERE id = ? AND deleted_at IS NULL")
    .bind(id)
    .first<{ user_id: string }>();
  if (!idea) return { ok: false, status: 404, error: "idea not found" };
  if (idea.user_id === userId) return { ok: false, status: 400, error: "that's your own idea" };
  await env.DB.prepare("INSERT OR IGNORE INTO idea_takes (idea_id, user_id) VALUES (?, ?)").bind(id, userId).run();
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM idea_takes WHERE idea_id = ?").bind(id).first<{ n: number }>();
  return { ok: true, takes: Number(n?.n ?? 0) };
}

export type ModResult = { ok: true } | { ok: false; status: 400 | 403 | 404 | 409 | 429; error: string };
const REASONS = ["spam", "abuse", "misleading", "other"];

/** Report an idea (once per user, not your own). It disappears for the reporter at once, for everyone after
 *  IDEA_REPORT_HIDE reports. */
export async function reportIdea(env: Env, userId: string, id: string, reason: unknown): Promise<ModResult> {
  const why = REASONS.includes(String(reason)) ? String(reason) : "other";
  const idea = await env.DB.prepare("SELECT user_id FROM ideas WHERE id = ? AND deleted_at IS NULL")
    .bind(id)
    .first<{ user_id: string }>();
  if (!idea) return { ok: false, status: 404, error: "idea not found" };
  if (idea.user_id === userId) return { ok: false, status: 400, error: "delete your own idea instead" };
  await env.DB.prepare("INSERT OR IGNORE INTO idea_reports (idea_id, user_id, reason) VALUES (?, ?, ?)")
    .bind(id, userId, why)
    .run();
  return { ok: true };
}

/** The author deletes their idea (soft delete: takes and reports stay for the record). */
export async function deleteIdea(env: Env, userId: string, id: string): Promise<ModResult> {
  const r = await env.DB.prepare("UPDATE ideas SET deleted_at = unixepoch() WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
    .bind(id, userId)
    .run();
  if (r.meta.changes === 1) return { ok: true };
  const exists = await env.DB.prepare("SELECT 1 AS x FROM ideas WHERE id = ?").bind(id).first();
  return exists
    ? { ok: false, status: 403, error: "only the author can delete an idea" }
    : { ok: false, status: 404, error: "idea not found" };
}

/** Pick your own handle: validated by core's checkHandle, unique, at most once a day. */
export async function setHandle(env: Env, userId: string, raw: unknown): Promise<ModResult & { handle?: string }> {
  const chk = checkHandle(raw);
  if (!chk.ok) return { ok: false, status: 400, error: chk.error };
  await ensureHandle(env, userId);
  try {
    const r = await env.DB.prepare(
      `UPDATE users SET handle = ?1, handle_set_at = unixepoch()
       WHERE privy_id = ?2 AND (handle_set_at IS NULL OR handle_set_at < unixepoch() - 86400 OR handle = ?1)`,
    )
      .bind(chk.handle, userId)
      .run();
    if (r.meta.changes !== 1) return { ok: false, status: 429, error: "you can change your name once a day" };
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error).message))) return { ok: false, status: 409, error: "that name is taken" };
    throw e;
  }
  return { ok: true, handle: chk.handle };
}

export interface BoardRowOut {
  rank: number | null;
  handle: string;
  trades: number;
  wins: number;
  /** Return on risk: total net ÷ total collateral. */
  ror: number;
  me: boolean;
  /** The trader's Solana wallet (public on chain), so anyone can check the trades on Solscan. */
  wallet: string | null;
}

type Agg = {
  user_id: string;
  handle: string | null;
  wallet: string | null;
  trades: number;
  wins: number;
  net: number;
  coll: number;
};
const AGG = `SELECT p.user_id, u.handle, u.wallet, COUNT(*) AS trades, SUM(CASE WHEN r.net > 0 THEN 1 ELSE 0 END) AS wins,
    SUM(r.net) AS net, SUM(p.collateral) AS coll
  FROM receipts r JOIN positions p ON p.id = r.position_id LEFT JOIN users u ON u.privy_id = p.user_id
  WHERE r.closed_at >= ?1`;

/** Live leaderboard from closed receipts since `sinceSec` (0 = all time). Top `limit` ranked rows, plus the viewer. */
export async function leaderboard(env: Env, sinceSec: number, viewer: string | null, limit = 50) {
  const ranked = await env.DB.prepare(
    `${AGG} GROUP BY p.user_id HAVING COUNT(*) >= ?2 AND SUM(p.collateral) > 0
     ORDER BY SUM(r.net) / SUM(p.collateral) DESC, COUNT(*) DESC, p.user_id LIMIT ?3`,
  )
    .bind(sinceSec, MIN_RANKED_TRADES, limit)
    .all<Agg>();
  const out = async (a: Agg, rank: number | null): Promise<BoardRowOut> => ({
    rank,
    handle: a.handle ?? handleFromHash(await hashOf(a.user_id)),
    trades: Number(a.trades),
    wins: Number(a.wins),
    ror: a.coll ? a.net / a.coll : 0,
    me: a.user_id === viewer,
    wallet: a.wallet ?? null,
  });
  const rows = await Promise.all(ranked.results.map((a, i) => out(a, i + 1)));
  let me: BoardRowOut | null = rows.find((r) => r.me) ?? null;
  if (viewer && !me) {
    const a = await env.DB.prepare(`${AGG} AND p.user_id = ?2 GROUP BY p.user_id`).bind(sinceSec, viewer).first<Agg>();
    const handle = (
      await env.DB.prepare("SELECT handle FROM users WHERE privy_id = ?").bind(viewer).first<{ handle: string | null }>()
    )?.handle;
    me = a
      ? await out(a, null)
      : {
          rank: null,
          handle: handle ?? handleFromHash(await hashOf(viewer)),
          trades: 0,
          wins: 0,
          ror: 0,
          me: true,
          wallet: null,
        };
  }
  return { rows, me };
}

/* ---------- routes ---------- */
type Ctx = { Bindings: Env; Variables: AuthVars };

/** The signed-in user if a valid token is sent, else null (public routes still work without one). */
async function viewerOf(env: Env, authz: string | undefined) {
  const token = authz?.startsWith("Bearer ") ? authz.slice(7) : "";
  if (!token) return null;
  try {
    return (await verifyPrivyToken(token, env)).userId;
  } catch {
    return null;
  }
}

/** Public: the ideas feed and the leaderboard (with the viewer's flags and row when signed in). */
export const socialPublic = new Hono<Ctx>();

socialPublic.get("/social/ideas", async (c) => {
  const sym = c.req.query("sym")?.toUpperCase() ?? null;
  if (sym && !IDEA_SYMS.includes(sym as IdeaSym)) return c.json({ error: "unknown market" }, 400);
  const viewer = await viewerOf(c.env, c.req.header("authorization"));
  return c.json({ ideas: await listIdeas(c.env, viewer, sym) });
});

socialPublic.get("/social/leaderboard", async (c) => {
  const scope = c.req.query("scope") === "all" ? "all" : "week";
  const wk = weekOf();
  const viewer = await viewerOf(c.env, c.req.header("authorization"));
  const { rows, me } = await leaderboard(c.env, scope === "week" ? Math.floor(wk.start / 1000) : 0, viewer);
  return c.json({
    scope,
    since: scope === "week" ? wk.start : 0,
    ends: scope === "week" ? wk.ends : null,
    minTrades: MIN_RANKED_TRADES,
    rows,
    me,
  });
});

/** Signed in: your handle, posting and taking ideas. */
export const socialAuthed = new Hono<Ctx>();
socialAuthed.get("/social/me", requireAuth, async (c) => c.json({ handle: await ensureHandle(c.env, c.get("userId")) }));

socialAuthed.post("/social/ideas", requireAuth, async (c) => {
  const body = await c.req.json<{ sym?: unknown; dir?: unknown; shape?: unknown }>().catch(() => ({}));
  const sym = String((body as { sym?: unknown }).sym ?? "").toUpperCase() as IdeaSym;
  let p0: number | null = null;
  if (IDEA_SYMS.includes(sym))
    p0 = await getPrices(c.env)
      .then((p) => p[sym] ?? null)
      .catch(() => null);
  const r = await postIdea(c.env, c.get("userId"), body, p0);
  if (!r.ok) return c.json({ error: r.error }, r.status);
  const [idea] = (await listIdeas(c.env, c.get("userId"), null, 40)).filter((i) => i.id === r.id);
  return c.json({ idea }, 201);
});

socialAuthed.put("/social/handle", requireAuth, async (c) => {
  const body = await c.req.json<{ handle?: unknown }>().catch(() => ({}) as { handle?: unknown });
  const r = await setHandle(c.env, c.get("userId"), body.handle);
  if (!r.ok) return c.json({ error: r.error }, r.status);
  return c.json({ handle: r.handle });
});

socialAuthed.post("/social/ideas/:id/report", requireAuth, async (c) => {
  const body = await c.req.json<{ reason?: unknown }>().catch(() => ({}) as { reason?: unknown });
  const r = await reportIdea(c.env, c.get("userId"), c.req.param("id"), body.reason);
  if (!r.ok) return c.json({ error: r.error }, r.status);
  return c.json({ ok: true });
});

socialAuthed.delete("/social/ideas/:id", requireAuth, async (c) => {
  const r = await deleteIdea(c.env, c.get("userId"), c.req.param("id"));
  if (!r.ok) return c.json({ error: r.error }, r.status);
  return c.json({ ok: true });
});

socialAuthed.post("/social/ideas/:id/take", requireAuth, async (c) => {
  const r = await takeIdea(c.env, c.get("userId"), c.req.param("id"));
  if (!r.ok) return c.json({ error: r.error }, r.status);
  return c.json({ takes: r.takes });
});
