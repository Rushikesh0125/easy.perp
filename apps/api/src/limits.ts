/* Sponsored-transaction budget. A slot is reserved in ONE SQL statement (count check + insert), so concurrent
   requests can't all pass the check before any of them is recorded. Limits: per user per hour, and for the whole app
   per day (the global cap is what stops many throwaway accounts from draining the fee payer). */
import type { Env } from "./env";

export const SPONSOR_DEFAULTS = { hourlyPerUser: 30, dailyGlobal: 2000 };

/** Reserve-or-refuse in a single statement. ?1 slot id, ?2 user, ?3 per-user hourly cap, ?4 global daily cap. */
export const RESERVE_SQL = `INSERT INTO sponsored (sig, user_id)
SELECT ?1, ?2
WHERE (SELECT COUNT(*) FROM sponsored WHERE user_id = ?2 AND created_at > unixepoch() - 3600) < ?3
  AND (SELECT COUNT(*) FROM sponsored WHERE created_at > unixepoch() - 86400) < ?4`;

export type Reservation = { ok: true; slot: string } | { ok: false; reason: "user" | "global" };

export async function reserveSponsorSlot(env: Env, userId: string): Promise<Reservation> {
  const perUser = Number(env.SPONSOR_HOURLY_LIMIT ?? SPONSOR_DEFAULTS.hourlyPerUser);
  const global = Number(env.SPONSOR_DAILY_LIMIT ?? SPONSOR_DEFAULTS.dailyGlobal);
  const slot = `pending:${crypto.randomUUID()}`;
  const r = await env.DB.prepare(RESERVE_SQL).bind(slot, userId, perUser, global).run();
  if (r.meta.changes === 1) return { ok: true, slot };
  // Refused: say which cap was hit (read-only, after the fact; it doesn't affect the decision).
  const mine = await env.DB.prepare("SELECT COUNT(*) AS n FROM sponsored WHERE user_id = ? AND created_at > unixepoch() - 3600")
    .bind(userId)
    .first<{ n: number }>();
  return { ok: false, reason: (mine?.n ?? 0) >= perUser ? "user" : "global" };
}

/** The transaction was sent: replace the placeholder with its signature. */
export async function confirmSponsorSlot(env: Env, slot: string, signature: string) {
  await env.DB.prepare("UPDATE sponsored SET sig = ? WHERE sig = ?").bind(signature, slot).run();
}

/** Nothing was sent (policy or simulation refused it): give the slot back. */
export async function releaseSponsorSlot(env: Env, slot: string) {
  await env.DB.prepare("DELETE FROM sponsored WHERE sig = ?").bind(slot).run();
}
