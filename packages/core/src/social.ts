/* Crowd: shared trade ideas and the leaderboard week. Used by the web app (building and showing ideas) and the API
   (validating them). An idea's shape is the drawing relative to the price when posted: t in hours after posting,
   r = price ÷ price when posted. */

export type IdeaShape = { t: number; r: number }[];
export type IdeaSym = "SOL" | "ETH" | "BTC";
export const IDEA_SYMS: readonly IdeaSym[] = ["SOL", "ETH", "BTC"];

export const IDEA_LIMITS = {
  maxPoints: 80,
  maxHours: 24,
  /** Furthest a drawing may go from the posted price (ratio), either way. */
  minR: 0.5,
  maxR: 2,
  /** Smallest drawn move (end vs start) that counts as a direction. */
  minMove: 0.001,
};

/** Minimum closed trades to be ranked. */
export const MIN_RANKED_TRADES = 3;

export type ShapeCheck = { ok: true; shape: IdeaShape; horizon: number } | { ok: false; error: string };

/** Validates and normalises a drawn shape for direction `dir`: starts at {0, 1}, time strictly increasing, inside the
 *  limits, and the end on the side of `dir`. Values are rounded so stored ideas stay small. */
export function checkIdeaShape(raw: unknown, dir: unknown): ShapeCheck {
  if (dir !== "up" && dir !== "down") return { ok: false, error: "dir must be up or down" };
  if (!Array.isArray(raw)) return { ok: false, error: "shape must be an array" };
  if (raw.length < 2 || raw.length > IDEA_LIMITS.maxPoints)
    return { ok: false, error: `shape needs 2 to ${IDEA_LIMITS.maxPoints} points` };
  const shape: IdeaShape = [];
  for (const q of raw) {
    const t = Number((q as { t?: unknown })?.t);
    const r = Number((q as { r?: unknown })?.r);
    if (!Number.isFinite(t) || !Number.isFinite(r)) return { ok: false, error: "shape points need numeric t and r" };
    if (r < IDEA_LIMITS.minR || r > IDEA_LIMITS.maxR) return { ok: false, error: "shape goes too far from the price" };
    const prev = shape[shape.length - 1];
    if (prev ? t <= prev.t : Math.abs(t) > 1e-6) return { ok: false, error: "shape must start at t=0 and move forward in time" };
    shape.push({ t: Math.round(t * 1e4) / 1e4, r: Math.round(r * 1e6) / 1e6 });
  }
  shape[0] = { t: 0, r: 1 };
  const end = shape[shape.length - 1]!;
  if (end.t > IDEA_LIMITS.maxHours) return { ok: false, error: `shape can be at most ${IDEA_LIMITS.maxHours}h long` };
  const move = end.r - 1;
  if (Math.abs(move) < IDEA_LIMITS.minMove) return { ok: false, error: "shape is too flat" };
  if (move > 0 !== (dir === "up")) return { ok: false, error: "shape ends on the wrong side for its direction" };
  return { ok: true, shape, horizon: end.t };
}

/** Leaderboard week: weeks start Monday 00:00 UTC. Returns the week number, its start and its end (epoch ms). */
export function weekOf(now = Date.now()) {
  const MON = 4 * 86_400_000; // 1970-01-05 was a Monday
  const WEEK = 7 * 86_400_000;
  const w = Math.floor((now - MON) / WEEK);
  return { w, start: MON + w * WEEK, ends: MON + (w + 1) * WEEK };
}

const ADJ = ["quiet", "swift", "lucky", "steady", "bold", "calm", "sharp", "patient", "early", "brave", "keen", "lazy"];
const NOUN = ["wick", "candle", "pivot", "trend", "dip", "range", "tape", "chart", "level", "swing", "retest", "breakout"];

/** Pseudonymous handle from a user id hash (attempt > 0 adds digits for collisions). Never derived from personal data. */
export function handleFromHash(hash: Uint8Array, attempt = 0) {
  const a = ADJ[hash[0]! % ADJ.length]!;
  const n = NOUN[hash[1]! % NOUN.length]!;
  const num = ((hash[2]! << 8) | hash[3]!) % (attempt ? 10_000 : 100);
  return `${a}${n}${attempt ? num + attempt * 7 : num}`.slice(0, 20);
}

/** Ideas hidden from everyone after this many reports (each reporter stops seeing it at once). */
export const IDEA_REPORT_HIDE = 3;

const RESERVED = /^(admin|support|easyperp|easy_perp|jupiter|official|mod|moderator|you|trader|system)$/;
/** A handle the user picks: 3–20 of a–z, 0–9 and _, starting with a letter, not reserved. Returns it lowercased. */
export function checkHandle(raw: unknown): { ok: true; handle: string } | { ok: false; error: string } {
  const h = String(raw ?? "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase();
  if (!/^[a-z][a-z0-9_]{2,19}$/.test(h)) return { ok: false, error: "use 3 to 20 letters, numbers or _, starting with a letter" };
  if (RESERVED.test(h)) return { ok: false, error: "that name is reserved" };
  return { ok: true, handle: h };
}
