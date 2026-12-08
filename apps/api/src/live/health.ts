/* Market status for the app, in plain words. Two checks, both from Jupiter's own accounts:
   - paused: Jupiter's price feed for the market stopped updating, so orders would sit unfilled.
   - busy / full: how much of the pool this side borrows from is in use. From 80% the fee to keep a trade open
     climbs fast; past 95% (or Jupiter's own caps) a new trade may not fit.
   Reads that fail never block a trade (Jupiter still enforces its own rules); they just report "ok". */
import { POOL_LEVELS, poolSide, priceFeedAgeSec } from "@easyperp/jupiter";
import type { Env } from "../env";
import { getVenue, rpcOf } from "./chain";

export type Sym = "SOL" | "ETH" | "BTC";
export type Dir = "up" | "down";

/** The price feed updates every few seconds; a minute without one means Jupiter isn't filling right now. */
export const FEED_STALE_SEC = 60;

export interface SideStatus {
  busy: boolean;
  /** Largest trade size (USD) that fits right now. */
  roomUsd: number;
}
export interface MarketStatus {
  paused: boolean;
  up: SideStatus;
  down: SideStatus;
}

export const MESSAGES = {
  paused: (sym: string) =>
    `Trading ${sym} is paused for a moment while prices catch up. Nothing was taken from your wallet. Try again in a minute.`,
  full: (roomUsd: number) =>
    roomUsd >= 10
      ? `This trade is too big for the market right now. Try $${Math.floor(roomUsd).toLocaleString("en-US")} or less of exposure, or try again later.`
      : "This market is full right now. Try the other direction, or try again later.",
};

let feedCache: { at: number; age: Record<string, number | null> } | null = null;

async function feedAges(env: Env): Promise<Record<string, number | null>> {
  if (feedCache && Date.now() - feedCache.at < 5000) return feedCache.age;
  const v = await getVenue(env);
  const rpc = rpcOf(env);
  const now = Math.floor(Date.now() / 1000);
  const syms: Sym[] = ["SOL", "ETH", "BTC"];
  const ages = await Promise.all(syms.map((s) => priceFeedAgeSec(rpc, v.custodies[s].data.dovesAgOracle, now)));
  feedCache = { at: Date.now(), age: Object.fromEntries(syms.map((s, i) => [s, ages[i] ?? null])) };
  return feedCache.age;
}

export async function marketStatus(env: Env, prices: Record<Sym, number>): Promise<Record<Sym, MarketStatus>> {
  const [v, ages] = await Promise.all([getVenue(env), feedAges(env).catch(() => ({}) as Record<string, number | null>)]);
  const out = {} as Record<Sym, MarketStatus>;
  for (const s of ["SOL", "ETH", "BTC"] as Sym[]) {
    const side = (d: Dir): SideStatus => {
      const p = poolSide(v.custodies[s].data, v.custodies.USDC.data, d, prices[s]);
      return { busy: p.used >= POOL_LEVELS.busy, roomUsd: Math.floor(p.roomUsd) };
    };
    const age = ages[s];
    out[s] = { paused: age != null && age > FEED_STALE_SEC, up: side("up"), down: side("down") };
  }
  return out;
}

/** Why a new trade can't go now, or null. Fails open: a read error returns null. */
export async function blockOpen(
  env: Env,
  prices: Record<Sym, number>,
  sym: Sym,
  dir: Dir,
  sizeUsd: number,
): Promise<{ status: 422 | 503; error: string; reason: "paused" | "full" } | null> {
  const st = await marketStatus(env, prices).catch((e) => {
    console.error("market status unavailable", e);
    return null;
  });
  const m = st?.[sym];
  if (!m) return null;
  if (m.paused) return { status: 503, error: MESSAGES.paused(sym), reason: "paused" };
  if (sizeUsd > m[dir].roomUsd) return { status: 422, error: MESSAGES.full(m[dir].roomUsd), reason: "full" };
  return null;
}
