/* Crowd: shared trade ideas (drawn paths) and the weekly leaderboard.
   Real ideas and the live leaderboard come from the API (/api/social/*). A seeded, simulated crowd fills the feed and
   the demo board so the demo always works, and stands in entirely when the API can't be reached.
   Ideas are stored as a shape relative to the price when posted, so anyone can take one at today's price. */
import { calc, checkIdeaShape, isTrade, MARKETS, MIN_RANKED_TRADES, type Pt, type Trade, weekOf } from "@easyperp/core";
import { create } from "zustand";
import { AUTH_MODE, useAuth } from "../auth/store";
import { account, actions, type Span, spanFor, toast, tradeInput, useApp } from "../store";
import { api } from "./api";
import { livePath } from "./live";
import { award } from "./xp";

export { weekOf };

export interface Idea {
  id: string;
  /** Simulated trader: index into HANDLES, or -1 for you. Real ideas use `handle`. */
  who: number;
  /** Real idea from the server: the poster's handle (without @). */
  handle?: string;
  /** Came from the server (a real person posted it). */
  remote?: boolean;
  /** Real idea you posted. */
  mine?: boolean;
  sym: string;
  dir: "up" | "down";
  postedAt: number;
  /** Shape: t in hours after posting, r = price ÷ price when posted. Starts at {0, 1}. */
  shape: { t: number; r: number }[];
  /** Price when posted. Seeded ideas read it from history (it can change once live history loads). */
  p0?: number;
  tails: number;
  /** You took this idea. */
  took?: boolean;
}

export interface BoardRow {
  who: number;
  trades: number;
  wins: number;
  /** Return on risk: total net ÷ total collateral committed. */
  ror: number;
}

export const HANDLES = [
  "solsurfer",
  "wickhunter",
  "dipbuyer",
  "quietlong",
  "gammaghost",
  "candlewitch",
  "basisbro",
  "thetaqueen",
  "rangebound",
  "mooncalf",
  "flatliner",
  "tapereader",
  "slowhands",
  "fadeking",
  "retestrhea",
  "pivotpete",
];
export const handle = (who: number) => (who < 0 ? "You" : `@${HANDLES[who]}`);

/** Display name for an idea's poster. */
export const ideaName = (i: Idea) => (i.mine || i.who < 0 ? "You" : i.handle ? `@${i.handle}` : handle(i.who));
export const isMine = (i: Idea) => !!i.mine || i.who < 0;

/** Minimum closed trades to be ranked. */
export const MIN_TRADES = MIN_RANKED_TRADES;

function seeded(s: number) {
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const H = 3_600_000;
const SYMS = ["SOL", "SOL", "ETH", "BTC"];
const HORIZONS = [1, 4, 4, 4, 24];

/** A plausible drawn shape: steady, fast-then-flat, or dip-then-go. Size like a typical move for the horizon. */
function makeShape(g: () => number, sym: string, dir: "up" | "down", h: number) {
  const m = MARKETS[sym]!;
  const s = dir === "up" ? 1 : -1;
  const move = s * m.vol4h * Math.sqrt(h / 4) * (0.7 + g() * 0.9);
  const kind = Math.floor(g() * 3);
  const f = (x: number) =>
    kind === 0 ? x : kind === 1 ? 1 - (1 - x) ** 2 : x ** 1.6 - 0.32 * Math.sin(Math.PI * Math.min(1, x * 1.6));
  const shape: Idea["shape"] = [];
  for (let i = 0; i <= 12; i++) {
    const x = i / 12;
    shape.push({ t: +(h * x).toFixed(4), r: 1 + move * f(x) });
  }
  return shape;
}

function seedIdea(g: () => number, at: number, n: number): Idea {
  const sym = SYMS[Math.floor(g() * SYMS.length)]!;
  const dir = g() < 0.62 ? "up" : "down";
  const h = HORIZONS[Math.floor(g() * HORIZONS.length)]!;
  // Posted somewhere in the first 70% of its own range, so it is still playing out.
  const postedAt = at - Math.min(3, h * 0.7) * g() * H;
  return {
    id: `I${n}`,
    who: Math.floor(g() * HANDLES.length),
    sym,
    dir,
    postedAt,
    shape: makeShape(g, sym, dir, h),
    tails: Math.floor(g() ** 2 * 40),
  };
}

/** Seeded leaderboard rows for the other traders. */
function seedBoard(scope: "week" | "all"): BoardRow[] {
  const g = seeded(scope === "week" ? weekOf().w * 97 + 11 : 424242);
  const k = scope === "week" ? 1 : 6;
  return HANDLES.map((_h, who) => {
    const trades = Math.round((2 + g() * 34) * k);
    const wr = 0.3 + g() * 0.45;
    const wins = Math.round(trades * wr);
    // Better win rates tend to have better returns, with plenty of noise.
    const ror = (wr - 0.45) * 2.2 + (g() - 0.5) * 0.6;
    return { who, trades, wins, ror: Math.max(-0.9, ror) };
  });
}

/** A leaderboard row from the server (live trades). */
export interface LiveRow {
  rank: number | null;
  handle: string;
  trades: number;
  wins: number;
  ror: number;
  me: boolean;
  /** Public Solana wallet, for a Solscan link. */
  wallet: string | null;
}
export interface LiveBoard {
  rows: LiveRow[];
  me: LiveRow | null;
  ends: number | null;
}

interface CState {
  now: number;
  /** Simulated ideas (always there; shown after the real ones). */
  ideas: Idea[];
  /** Real ideas from the server; null until loaded or while the API can't be reached. */
  remote: Idea[] | null;
  /** The API answered the last request. */
  online: boolean;
  /** Live leaderboards by scope, from the server. */
  live: Partial<Record<"week" | "all", LiveBoard>>;
  view: "ideas" | "daily" | "board" | "you";
  /** Leaderboard: live trades (server) or the demo board (simulated crowd + your demo trades). */
  source: "live" | "demo";
  scope: "week" | "all";
  filter: "all" | string;
  seq: number;
  /** Your handle on the server (signed in with Privy). */
  myHandle: string | null;
  /** Simulated ideas you hid on this device. */
  hidden: string[];
}

const t0 = Date.now();
const g0 = seeded(Math.floor(t0 / H));
export const useCrowd = create<CState>(() => ({
  now: t0,
  ideas: Array.from({ length: 9 }, (_x, i) => seedIdea(g0, t0, i)).sort((a, b) => b.postedAt - a.postedAt),
  remote: null,
  online: false,
  live: {},
  view: "ideas",
  source: "demo",
  scope: "week",
  filter: "all",
  seq: 9,
  myHandle: null,
  hidden: [],
}));
const get = useCrowd.getState;
const set = useCrowd.setState;

/* ---------- derived ---------- */
function histAt(hist: Pt[], t: number) {
  if (!hist.length) return undefined;
  if (t <= hist[0]!.t) return hist[0]!.p;
  for (let i = 1; i < hist.length; i++) {
    const a = hist[i - 1]!,
      b = hist[i]!;
    if (t <= b.t) return a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t || 1);
  }
  return hist[hist.length - 1]!.p;
}

export interface IdeaView {
  ago: number;
  h: number;
  p0: number;
  target: number;
  /** Drawn path in chart time (hours from now) and prices. */
  path: Pt[];
  /** Share of the drawn move done so far (negative = price went the other way). */
  progress: number;
  /** Price change since posted, in the idea's direction, as a fraction. */
  move: number;
  ended: boolean;
}

export function ideaView(i: Idea, now: number): IdeaView {
  const m = MARKETS[i.sym]!;
  const ago = Math.max(0, (now - i.postedAt) / H);
  const h = i.shape[i.shape.length - 1]!.t;
  const p0 = i.p0 ?? histAt(m.hist, -ago) ?? m.price;
  const target = p0 * i.shape[i.shape.length - 1]!.r;
  const g = i.dir === "up" ? 1 : -1;
  return {
    ago,
    h,
    p0,
    target,
    path: i.shape.map((q) => ({ t: q.t - ago, p: p0 * q.r })),
    progress: (m.price - p0) / (target - p0 || 1),
    move: (g * (m.price - p0)) / p0,
    ended: ago >= h,
  };
}

/** Your stats from this session's closed demo trades. */
export function myRow(): BoardRow | null {
  const s = useApp.getState();
  if (!s.user) return null;
  const r = s.receipts;
  const coll = r.reduce((a, x) => a + x.coll, 0);
  return {
    who: -1,
    trades: r.length,
    wins: r.filter((x) => x.net > 0).length,
    ror: coll ? r.reduce((a, x) => a + x.net, 0) / coll : 0,
  };
}

/** Ranked rows (others + you if you have enough trades). */
export function board(scope: "week" | "all"): { rows: (BoardRow & { rank: number })[]; me: BoardRow | null } {
  const me = myRow();
  const rows = seedBoard(scope).filter((r) => r.trades >= MIN_TRADES);
  if (me && me.trades >= MIN_TRADES) rows.push(me);
  rows.sort((a, b) => b.ror - a.ror || b.trades - a.trades);
  return { rows: rows.map((r, i) => ({ ...r, rank: i + 1 })), me };
}

/** This week's rank per handle, for the idea cards. */
export function weekRanks() {
  const out = new Map<number, number>();
  for (const r of board("week").rows) out.set(r.who, r.rank);
  return out;
}

/** The feed: real ideas first (newest first), then the simulated crowd. */
export function feed(s: Pick<CState, "ideas" | "remote"> = get()) {
  return [...(s.remote ?? []), ...s.ideas];
}

/** Signed in with Privy, so posts and takes go to the server. Demo sign-in stays local. */
const canWrite = () => AUTH_MODE === "privy" && useAuth.getState().phase === "in" && !!useAuth.getState().api;

type IdeaOut = {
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
};
const fromServer = (i: IdeaOut): Idea => ({
  id: i.id,
  who: 0,
  handle: i.handle,
  remote: true,
  mine: i.mine,
  sym: i.sym,
  dir: i.dir,
  postedAt: i.postedAt,
  shape: i.shape,
  p0: i.p0,
  tails: i.takes,
  took: i.took,
});

/** Loads real ideas (and the live board if it's showing). Failures leave the simulated crowd in place. */
/** Signed in with Privy: posts, takes, reports and names go to the server. */
export const crowdWritable = () => canWrite();

export async function syncCrowd() {
  if (canWrite() && !get().myHandle)
    api<{ handle: string }>("/social/me")
      .then((r) => set({ myHandle: r.handle }))
      .catch(() => {});
  try {
    const r = await api<{ ideas: IdeaOut[] }>("/social/ideas");
    const first = !get().online;
    // Someone took one of your real ideas since the last sync.
    const before = new Map((get().remote ?? []).filter((x) => x.mine).map((x) => [x.id, x.tails]));
    const next = r.ideas.map(fromServer);
    for (const x of next)
      if (x.mine && before.has(x.id) && x.tails > before.get(x.id)!) {
        toast(`Someone took your ${x.sym} idea`);
        award({ k: "taken" });
      }
    set({ remote: next, online: true, ...(first ? { source: "live" as const } : {}) });
  } catch {
    set({ remote: null, online: false, source: "demo" });
    return;
  }
  const { view, source, scope } = get();
  if (view === "board" && source === "live") await loadBoard(scope);
}

async function loadBoard(scope: "week" | "all") {
  try {
    const b = await api<LiveBoard>(`/social/leaderboard?scope=${scope}`);
    set((s) => ({ live: { ...s.live, [scope]: b }, online: true }));
  } catch {
    set({ online: false });
  }
}

/* ---------- actions ---------- */
export const crowd = {
  setView(view: CState["view"]) {
    set({ view });
    if (view === "board" && get().source === "live") loadBoard(get().scope);
  },
  setScope(scope: CState["scope"]) {
    set({ scope });
    if (get().source === "live") loadBoard(scope);
  },
  setSource(source: CState["source"]) {
    set({ source });
    if (source === "live") loadBoard(get().scope);
  },
  /** Pick your public name (server checks it; once a day). Returns an error message or null. */
  async rename(raw: string): Promise<string | null> {
    try {
      const r = await api<{ handle: string }>("/social/handle", { method: "PUT", json: { handle: raw } });
      set((s) => ({
        myHandle: r.handle,
        remote: s.remote?.map((x) => (x.mine ? { ...x, handle: r.handle } : x)) ?? null,
      }));
      toast(`You're @${r.handle} in Crowd now`);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  },
  /** Report someone's real idea (hidden for you at once), or hide a simulated one on this device. */
  async report(id: string, reason: "spam" | "abuse" | "misleading" | "other" = "other") {
    const i = feed().find((x) => x.id === id);
    if (!i) return;
    if (!i.remote) {
      set((s) => ({ hidden: [...s.hidden, id] }));
      return toast("Hidden");
    }
    set((s) => ({ remote: s.remote?.filter((x) => x.id !== id) ?? null }));
    if (canWrite())
      await api(`/social/ideas/${id}/report`, { method: "POST", json: { reason } })
        .then(() => toast("Reported. You won't see this idea again."))
        .catch((e) => toast(`Couldn't report: ${(e as Error).message}`));
  },
  /** Delete your own idea (real ones on the server, demo ones here). */
  async remove(id: string) {
    const i = feed().find((x) => x.id === id);
    if (!i) return;
    if (!i.remote) {
      set((s) => ({ ideas: s.ideas.filter((x) => x.id !== id) }));
      return toast("Idea deleted");
    }
    try {
      await api(`/social/ideas/${id}`, { method: "DELETE" });
      set((s) => ({ remote: s.remote?.filter((x) => x.id !== id) ?? null }));
      toast("Idea deleted");
    } catch (e) {
      toast(`Couldn't delete: ${(e as Error).message}`);
    }
  },
  setFilter(filter: string) {
    set({ filter });
  },
  /** Load an idea's shape onto your Trade chart from now, at today's price. You still pick the risk and confirm. */
  take(id: string) {
    const i = feed().find((x) => x.id === id);
    if (!i) return;
    const m = MARKETS[i.sym]!;
    const h = i.shape[i.shape.length - 1]!.t;
    const span: Span = spanFor(h);
    actions.setMarket(i.sym);
    actions.pushUndo();
    actions.set({
      span,
      input: "draw",
      path: i.shape.filter((q) => q.t <= span + 1e-6).map((q) => ({ t: q.t, p: m.price * q.r })),
      tab: "trade",
      sheetOpen: false,
    });
    const bump = (list: Idea[] | null, takes?: number) =>
      list?.map((x) => (x.id === id ? { ...x, took: true, tails: takes ?? x.tails + (x.took ? 0 : 1) } : x)) ?? null;
    if (i.remote) {
      set((s) => ({ remote: bump(s.remote) }));
      if (canWrite())
        api<{ takes: number }>(`/social/ideas/${id}/take`, { method: "POST", json: {} })
          .then((r) => set((s) => ({ remote: bump(s.remote, r.takes) })))
          .catch(() => {});
    } else if (!i.took) set((s) => ({ ideas: bump(s.ideas)! }));
    if (!i.took) award({ k: "take" });
    toast(`${ideaName(i)}'s ${i.sym} drawing is on your chart, starting now. Set your risk, then confirm.`, 4500);
  },
  /** Share the drawing on the Trade chart as an idea. */
  async post() {
    const s = useApp.getState();
    if (!s.user) return account.signIn();
    const c = calc(tradeInput(s));
    if (!isTrade(c)) return;
    await crowd.postTrade(c, s.mkt);
  },
  /** Share a trade's drawn line (for example the one just opened, after the chart was cleared). */
  async postTrade(c: Trade, sym: string) {
    if (!useApp.getState().user) return account.signIn();
    const P = MARKETS[sym]!.price;
    const raw = c.path.filter((q) => q.t >= 0).map((q) => ({ t: q.t, r: q.p / P }));
    if (raw.length && raw[0]!.t > 0) raw.unshift({ t: 0, r: 1 });
    await postShape(sym, c.dir, raw, P);
  },
  /** Share an open live trade as an idea, starting now: what's left of its drawn line (if drawn in this browser),
      otherwise a straight line from the current price to its target by the end of the drawing or in 4 hours. */
  async postLive(p: {
    id: string;
    sym: string;
    dir: "up" | "down";
    entry: number;
    target: number;
    openedAt: number;
    mark: number | null;
  }) {
    if (!useApp.getState().user) return account.signIn();
    const P = p.mark ?? MARKETS[p.sym]!.price;
    const el = (Date.now() / 1000 - p.openedAt) / 3600;
    const drawn = livePath(p.id, p.entry);
    const rest = (drawn ?? []).filter((q) => q.t > el + 0.01);
    let raw: { t: number; r: number }[];
    if (rest.length >= 2) {
      // The rest of the line, moved to start at today's price (the idea is a shape from now).
      const k = P / rest[0]!.p;
      raw = [{ t: 0, r: 1 }, ...rest.map((q) => ({ t: q.t - el, r: (q.p * k) / P }))];
    } else {
      const h = Math.min(24, Math.max(1, (drawn?.[drawn.length - 1]?.t ?? 0) - el, 4));
      raw = [
        { t: 0, r: 1 },
        { t: h, r: p.target / P },
      ];
    }
    raw = raw.filter((q) => q.t <= 24);
    await postShape(p.sym, p.dir, raw, P);
  },
};

/** Post a shape (time in hours from now, price as a ratio of `P`) as an idea, or to the demo Crowd when offline. */
async function postShape(sym: string, dir: "up" | "down", raw: { t: number; r: number }[], P: number) {
  {
    // Keep at most ~60 points (always the last), then run the server's own check so errors show here.
    const step = Math.ceil(raw.length / 60);
    const thin = raw.filter((_q, k) => k % step === 0 || k === raw.length - 1);
    const chk = checkIdeaShape(thin, dir);
    if (!chk.ok) return toast(`Can't post this drawing: ${chk.error}.`);
    const shape = chk.shape;
    if (canWrite()) {
      try {
        const r = await api<{ idea: IdeaOut }>("/social/ideas", { method: "POST", json: { sym, dir, shape } });
        set((st) => ({ remote: [fromServer(r.idea), ...(st.remote ?? [])], online: true }));
        toast(`Posted your ${sym} idea to Crowd as @${r.idea.handle}`, 3500);
        award({ k: "post" });
      } catch (e) {
        toast(`Couldn't post: ${(e as Error).message}`);
      }
      return;
    }
    const id = `I${get().seq}`;
    const mine: Idea = { id, who: -1, sym, dir, postedAt: Date.now(), shape, p0: P, tails: 0 };
    set((st) => ({ ideas: [mine, ...st.ideas], seq: st.seq + 1 }));
    toast(`Posted your ${sym} idea to the demo Crowd`, 3000);
    award({ k: "post" });
    // Simulated crowd: a couple of traders take it.
    const g = seeded(Date.now() % 100_000);
    for (const ms of [6000, 15000]) {
      setTimeout(() => {
        const who = Math.floor(g() * HANDLES.length);
        set((st) => ({ ideas: st.ideas.map((x) => (x.id === id ? { ...x, tails: x.tails + 1 } : x)) }));
        toast(`${handle(who)} took your ${mine.sym} idea`);
        award({ k: "taken" });
      }, ms);
    }
  }
}

/* ---------- simulated activity: clock, new ideas, tails ---------- */
setInterval(() => {
  const now = Date.now();
  const st = get();
  const g = seeded(now % 1_000_003);
  let ideas = st.ideas;
  let seq = st.seq;
  if (g() < 0.25) {
    ideas = [{ ...seedIdea(g, now, seq), postedAt: now }, ...ideas].slice(0, 14);
    seq++;
  }
  if (g() < 0.5 && ideas.length) {
    const k = Math.floor(g() * ideas.length);
    if (ideas[k]!.who >= 0) ideas = ideas.map((x, i) => (i === k ? { ...x, tails: x.tails + 1 } : x));
  }
  set({ now, ideas, seq });
}, 15_000);

export const pct = (v: number, dp = 1) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(dp)}%`;
