/* App state and the simulated trading engine (SimClient). Every number comes from @easyperp/core.
   Live trading (Phase 5) will replace the order/position engine behind the same actions. */
import {
  calc,
  carryRate,
  clock,
  cosI,
  type EntryMode,
  type ExitMode,
  type ExitReason,
  IND_KINDS,
  type IndKind,
  isTrade,
  LIVE_MAX_COLLATERAL,
  MARKETS,
  makeActual,
  money,
  type OptionPatch,
  type PracticeOutcome,
  type Pt,
  practiceOutcome,
  SCENARIOS,
  type Settlement,
  settle,
  sgn,
  type Trade,
  type TradeInput,
  typicalMove,
  type VenueId,
  type VenueParams,
  venueById,
} from "@easyperp/core";
import { create } from "zustand";
import { AUTH_MODE, useAuth } from "./auth/store";
import { clamp, setEnd } from "./lib/chart";

/** The venue the user picked in Account (Phoenix by default). */
export const venue = (s: { venueId: VenueId } = get()) => venueById(s.venueId);
/** A live view of the picked venue: reading VENUE.x always gives the current venue's value. */
export const VENUE: VenueParams = new Proxy({} as VenueParams, {
  get: (_t, k) => venue()[k as keyof VenueParams],
});
export const GUEST_BAL = 500;
export const ORDER_STEPS = ["Moving funds", "Submitting order", "Waiting to fill", "Position open"] as const;

export type Tab = "trade" | "positions" | "predict" | "crowd" | "practice" | "account" | "earn";
/** Which product the app shows: perps trading, or Earn (stake USDC in the funding vault). */
export type Product = "trade" | "earn";
/** Chart views, named by candle size (15m, 1h, 4h, 1d). The key is the room to draw to the right of Now, in hours:
    16 candles, so a fifth of the chart is for drawing and the trade can last up to that long. */
export const SPANS = [4, 16, 64, 384] as const;
export type Span = (typeof SPANS)[number];
export const SPAN_LABEL: Record<Span, string> = { 4: "15m", 16: "1h", 64: "4h", 384: "1d" };
/** Candle size (hours) for each view. */
export const SPAN_CANDLE: Record<Span, number> = { 4: 0.25, 16: 1, 64: 4, 384: 24 };
/** How much history to show for each view (hours): 64 candles. */
export const SPAN_PAST: Record<Span, number> = { 4: 16, 16: 64, 64: 256, 384: 1536 };
/** History resolution (seconds) loaded for each view; 4h candles are built from 1h ones (Coinbase has no 4h). */
export const SPAN_G: Record<Span, number> = { 4: 900, 16: 3600, 64: 3600, 384: 86400 };
/** Quick-pick trade lengths (hours). */
export const HORIZONS = [0.25, 1, 4, 24] as const;
export const HORIZON_LABEL: Record<(typeof HORIZONS)[number], string> = { 0.25: "15m", 1: "1h", 4: "4h", 24: "1d" };
/** The smallest chart view a trade of `h` hours fits in. */
export const spanFor = (h: number): Span => SPANS.find((x) => x >= h - 1e-6) ?? SPANS[SPANS.length - 1]!;
export type Device = "auto" | "phone" | "phone360";
type Undo = { path: Pt[]; entryMode: EntryMode; exitMode: ExitMode; stopPrice: number | null; targets: number[]; lev?: number };

export interface Position {
  id: number;
  sym: string;
  dir: "up" | "down";
  g: 1 | -1;
  entryPrice: number;
  E: number;
  coll: number;
  lev: number;
  stop: number;
  target: number;
  liq: number;
  tEnd: number;
  timed: boolean;
  path: Pt[];
  hist: Pt[];
  feeOpen: number;
  carryPaid: number;
  carryN: number;
  rate: number;
  /** Targets in order; each closes its share when reached. */
  targets: { p: number; share: number; hit: boolean }[];
  tNow: number;
  tick: number;
  state: "open" | "exit";
  base: number;
  actual: Pt[];
  /** Notify when it closes (the reminder switch was on when it opened). */
  remind?: boolean;
}

export interface Receipt extends Settlement {
  id: number;
  sym: string;
  dir: "up" | "down";
  entry: number;
  E: number;
  path: Pt[];
  actual: Pt[];
  hist: Pt[];
  stop: number;
  target: number;
  reasonLbl: string;
  closedClock: string;
  base: number;
}

export interface Order {
  status: "confirm" | "running" | "failed" | "done";
  c: Trade;
  sym: string;
  path: Pt[];
  key: string;
  step: number;
  failAt?: number;
  fillPrice?: number;
  /** Live (Jupiter mainnet) order fields. */
  live?: boolean;
  /** The drawn levels moved to the live price (k = live price / chart price; entry is the dip for dip entries). */
  liveLevels?: { price: number; k: number; entry: number; stop: number; target: number; liq: number };
  /** A live dip entry that is signed and waiting for its price (sent by our server when the price gets there). */
  armed?: { trigger: number; expiresAt: number };
  orderId?: string;
  positionId?: string;
  note?: string;
  error?: string;
  protect?: "pending" | "ok" | "failed";
  /** Live: sent, but filling is taking longer than usual (the window can be closed; Positions follows it). */
  slow?: boolean;
}

export interface Prac {
  i: number;
  path: Pt[];
  undo: Pt[][];
  entryMode: EntryMode;
  exitMode: ExitMode;
  reveal: number;
  phase: "draw" | "reveal" | "done";
  streak: number;
  best: number;
  played: number;
  result: { o: PracticeOutcome; dirRight: boolean; targetHit: boolean } | null;
  /** Past calls, newest first (kept between visits). */
  hist: PracCall[];
}

export interface PracCall {
  id: string;
  sym: string;
  title: string;
  net: number;
  dirRight: boolean;
  at: number;
}

/** A resolved call: a closed trade or a finished practice round, kept between visits for the record of reads. */
export interface Read {
  sym: string;
  /** The price moved the way the call said. */
  right: boolean;
  at: number;
  src: "trade" | "practice";
}

export interface Toast {
  text: string;
  receiptId?: number;
}

export interface State {
  mode: "dark" | "light";
  device: Device;
  tab: Tab;
  product: Product;
  user: { name: string } | null;
  wallet: { addr: string; usdc: number };
  trading: number;
  budget: number;
  /** Collateral the trade puts in (USD). The loss follows from it and the exit the user sets on the chart. */
  size: number;
  lev: number;
  timed: boolean;
  mkt: string;
  input: "draw" | "updown";
  path: Pt[];
  undo: Undo[];
  entryMode: EntryMode;
  exitMode: ExitMode;
  dir: "up" | "down";
  horizon: number;
  /** Time range to the right of Now (hours). */
  span: Span;
  /** Price history drawn as a line or candlesticks. */
  chartStyle: "line" | "candle";
  /** Indicator applied to the trade chart (null = none). */
  ind: IndKind | null;
  /** Planned exit moved by the user (null = suggested exit). */
  stopPrice: number | null;
  /** Extra targets added by the user (prices); the drawing's end is always the last target. */
  targets: number[];
  conf: number;
  tool: "draw" | "move";
  sheetOpen: boolean;
  sigOpen: boolean;
  quick: boolean;
  menu: "mkt" | null;
  positions: Position[];
  receipts: Receipt[];
  order: Order | null;
  receiptId: number | null;
  onb: number | null;
  onbFund: number;
  pendingTrade: boolean;
  failNext: boolean;
  /** sim = demo engine; live = real orders on the picked venue (needs Privy sign-in). */
  venueMode: "sim" | "live";
  /** Where trades go: Phoenix Perps (order book) or Jupiter Perps (pool). Demo trades use its fees and limits. */
  venueId: VenueId;
  /** Phoenix live mode: USDC already in the Phoenix account and free to back a new trade; null until loaded. */
  phxFree: number | null;
  /** USDC in the signed-in wallet (live mode trades from it), mirrored from the auth store; null until loaded. */
  walletUsdc: number | null;
  /** Bumped on every live price tick so screens re-render. */
  mktVer: number;
  /** live = real prices and history; sim = built-in demo market data. */
  priceSource: "sim" | "live" | "loading";
  /** Who served the chart history (credited under the chart when it is CoinGecko). */
  chartSource: string | null;
  toast: Toast | null;
  prac: Prac;
  /** Record of reads, newest first. */
  reads: Read[];
  /** Local dates (YYYY-MM-DD) on which the user practised or looked at a trade's result: the streak. */
  days: string[];
  /** Tell the user when a trade they open closes, so they come back to see if the read was right. */
  remind: boolean;
  /** Open live positions, as last seen by the close watcher (pending reads). */
  liveOpen: number;
}

const store = {
  get(k: string) {
    try {
      return localStorage.getItem(`ep.${k}`);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(`ep.${k}`, v);
    } catch {}
  },
};

const initialPrac = (): Prac => ({
  i: 0,
  path: [],
  undo: [],
  entryMode: "now",
  exitMode: "tight",
  reveal: 0,
  phase: "draw",
  streak: 0,
  best: 0,
  played: 0,
  result: null,
  hist: loadHist(),
});

function loadList<T>(key: string, max: number): T[] {
  try {
    const v = JSON.parse(store.get(key) ?? "[]");
    return Array.isArray(v) ? v.slice(0, max) : [];
  } catch {
    return [];
  }
}
/** Reads saved so far; the first time, seeded from the practice history so earlier rounds still count. */
function loadReads(): Read[] {
  const r = loadList<Read>("reads", 30);
  if (r.length) return r;
  return loadHist().map((h) => ({ sym: h.sym, right: h.dirRight, at: h.at, src: "practice" as const }));
}
const dayKey = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** Days in a row with a check-in, counting back from today (or from yesterday, so the streak survives until today ends). */
export function streakDays(days: string[]): number {
  const have = new Set(days);
  const d = new Date();
  if (!have.has(dayKey(d.getTime()))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (have.has(dayKey(d.getTime()))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

function loadHist(): PracCall[] {
  try {
    const v = JSON.parse(store.get("pracHist") ?? "[]");
    return Array.isArray(v) ? v.slice(0, 20) : [];
  } catch {
    return [];
  }
}

export const useApp = create<State>(() => ({
  mode: store.get("mode") === "light" ? "light" : "dark",
  device: "auto",
  tab: "trade",
  product: "trade",
  user: null,
  wallet: { addr: "7xKp9wQe…R2mf3fQa", usdc: 0 },
  trading: 0,
  budget: 50,
  size: 100,
  lev: 5,
  timed: false,
  mkt: "SOL",
  input: "draw",
  path: [],
  undo: [],
  entryMode: "now",
  exitMode: "tight",
  dir: "up",
  horizon: 4,
  span: 4,
  chartStyle: store.get("chartStyle") === "candle" ? "candle" : "line",
  ind: IND_KINDS.includes(store.get("ind") as IndKind) ? (store.get("ind") as IndKind) : null,
  stopPrice: null,
  targets: [],
  conf: 70,
  tool: "draw",
  sheetOpen: false,
  sigOpen: false,
  quick: false,
  menu: null,
  positions: [],
  receipts: [],
  order: null,
  receiptId: null,
  onb: null,
  onbFund: 500,
  pendingTrade: false,
  failNext: false,
  // Remembered, so a reload doesn't silently drop a signed-in user back to demo trades.
  venueMode: AUTH_MODE === "privy" && store.get("venue") === "live" ? "live" : "sim",
  venueId: venueById(store.get("venueId")).id as VenueId,
  phxFree: null,
  walletUsdc: null,
  mktVer: 0,
  priceSource: "loading",
  chartSource: null,
  toast: null,
  prac: initialPrac(),
  reads: loadReads(),
  days: loadList<string>("days", 60),
  remind: store.get("remind") !== "off",
  liveOpen: 0,
}));

const get = useApp.getState;
const set = useApp.setState;
const setPrac = (p: Partial<Prac>) => set((s) => ({ prac: { ...s.prac, ...p } }));

/** One check-in per day: practising or opening a trade's result. Opening more trades never adds to it. */
export function markDay() {
  const k = dayKey();
  const days = get().days;
  if (days[0] === k) return;
  const next = [k, ...days.filter((d) => d !== k)].slice(0, 60);
  store.set("days", JSON.stringify(next));
  set({ days: next });
}
function noteRead(r: Read) {
  const reads = [r, ...get().reads].slice(0, 30);
  store.set("reads", JSON.stringify(reads));
  set({ reads });
}
// Looking at a trade's result counts as checking the read.
useApp.subscribe((s, prev) => {
  if (s.receiptId != null && s.receiptId !== prev.receiptId) markDay();
});

/* ---------- derived ---------- */
export const mkt = (s: State = get()) => MARKETS[s.mkt]!;
// Live trades are paid straight from the wallet's USDC, so that is the balance sizing and the header use.
useAuth.subscribe((a) => {
  const usdc = a.balances ? a.balances.usdc : null;
  if (usdc !== get().walletUsdc) set({ walletUsdc: usdc });
});
export const bal = (s: State = get()) =>
  !s.user
    ? GUEST_BAL
    : s.venueMode === "live"
      ? (s.walletUsdc ?? 0) + (s.venueId === "phoenix" ? (s.phxFree ?? 0) : 0)
      : s.trading + (s.order && s.order.status === "running" ? s.order.c.coll : 0);
/** Most collateral one trade may use: the balance, and in live mode also the per-order limit. */
export const maxColl = (s: State = get()) => (s.user && s.venueMode === "live" ? Math.min(bal(s), LIVE_MAX_COLLATERAL) : bal(s));
export function tradeInput(s: State = get()): TradeInput {
  return {
    m: mkt(s),
    venue: venue(s),
    mode: s.input,
    path: s.path,
    dir: s.dir,
    horizon: s.horizon,
    conf: s.conf,
    budget: s.budget,
    entryMode: s.entryMode,
    exitMode: s.exitMode,
    lev: s.lev,
    balance: maxColl(s),
    stopPrice: s.stopPrice,
    targets: s.targets,
    size: s.size,
  };
}
export const scn = (s: State = get()) => SCENARIOS[s.prac.i]!;
export function pracInput(s: State = get()): TradeInput {
  const p = s.prac;
  return {
    m: scn(s),
    venue: venue(s),
    mode: "draw",
    path: p.path,
    budget: 50,
    entryMode: p.entryMode,
    exitMode: p.exitMode,
    lev: 5,
    balance: 1000,
  };
}

/* ---------- toast ---------- */
let toastT: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, ms = 3200, receiptId?: number) {
  set({ toast: { text, receiptId } });
  clearTimeout(toastT);
  toastT = setTimeout(() => set({ toast: null }), ms);
}

/* ---------- trade drafting ---------- */
const snap = (s: State): Undo => ({
  path: s.path,
  entryMode: s.entryMode,
  exitMode: s.exitMode,
  stopPrice: s.stopPrice,
  targets: s.targets,
  lev: s.lev,
});
/** A new drawing starts from the suggested exit and a single target. */
const FRESH = { entryMode: "now" as EntryMode, exitMode: "tight" as ExitMode, stopPrice: null, targets: [] as number[] };
export const actions = {
  setTab(tab: Tab) {
    // The product follows the section: Earn is the vault, Account keeps whichever was in use.
    const product: Product = tab === "earn" ? "earn" : tab === "account" ? get().product : "trade";
    set({ tab, product, menu: null, sheetOpen: false });
  },
  /** Trade ⇄ Earn switch. Account is shared; other tabs belong to one product. */
  setProduct(product: Product) {
    const tab = get().tab;
    set({
      product,
      menu: null,
      sheetOpen: false,
      tab: tab === "account" ? "account" : product === "earn" ? "earn" : "trade",
    });
  },
  setInd(ind: IndKind | null) {
    store.set("ind", ind ?? "");
    set({ ind });
  },
  setChartStyle(chartStyle: "line" | "candle") {
    store.set("chartStyle", chartStyle);
    set({ chartStyle });
  },
  setMode(mode: "dark" | "light") {
    store.set("mode", mode);
    set({ mode });
  },
  setVenue(venueMode: "sim" | "live") {
    store.set("venue", venueMode);
    set({ venueMode });
  },
  /** Pick the execution venue (the leverage choices, 3-10x, fit every venue). */
  setVenueId(id: VenueId) {
    store.set("venueId", id);
    set({ venueId: id, phxFree: null });
  },
  toggleMode() {
    actions.setMode(get().mode === "dark" ? "light" : "dark");
  },
  setMarket(sym: string) {
    set({ mkt: sym, menu: null, path: [], undo: [], ...FRESH });
  },
  /** Before a drawing change: remember the current path for undo. */
  pushUndo() {
    set((s) => ({ undo: [...s.undo, snap(s)] }));
  },
  commitPath(path: Pt[], fresh: boolean) {
    // A fresh stroke always means drawing, even if quick pick was on.
    set(fresh ? { path, input: "draw", ...FRESH } : { path });
  },
  undo() {
    const s = get();
    const u = s.undo[s.undo.length - 1];
    if (u) set({ ...u, lev: u.lev ?? s.lev, undo: s.undo.slice(0, -1) });
  },
  clear() {
    set((s) => (s.path.length ? { undo: [...s.undo, snap(s)], path: [], sheetOpen: false, ...FRESH } : { sheetOpen: false }));
  },
  sample() {
    const P = mkt().price;
    const A: [number, number][] = [
      [0, 1],
      [0.5, 0.988],
      [1.25, 0.9715],
      [2, 0.99],
      [3, 1.0366],
      [4, 1.0772],
    ];
    const path: Pt[] = [];
    // Same shape at any range: time scaled to the range, size scaled like a typical move (√time).
    const span = get().span;
    const k = Math.min(3, Math.sqrt(span / 4));
    for (let t = 0; t <= 4.001; t += 0.25) path.push({ t: +((t * span) / 4).toFixed(4), p: P * (1 + (cosI(A, t) - 1) * k) });
    set((s) => ({ undo: [...s.undo, snap(s)], path, input: "draw", ...FRESH }));
  },
  // The dip fixes pick the exit for you, so they replace a manually moved exit.
  setEntry(v: EntryMode) {
    set(v === "dip" ? { entryMode: "dip", exitMode: "tight", stopPrice: null } : { entryMode: v });
  },
  setExitWide() {
    set({ exitMode: "wide", entryMode: "now", stopPrice: null });
  },
  keep() {
    set({ entryMode: "now", exitMode: "tight", stopPrice: null });
  },
  /** Apply a coach option (one change to the current setup). Undo brings the previous setup back. */
  applyOption(patch: OptionPatch, title: string) {
    set((s) => ({ undo: [...s.undo, snap(s)], ...patch }));
    toast(`${title} applied. Undo to go back.`);
  },
  /** Move the planned exit or a target (index into the trade's targets; the last one is the drawing's end). */
  setLevel(which: "exit" | number, price: number) {
    const s = get();
    if (which === "exit") return set({ stopPrice: price });
    const c = calc(tradeInput(s));
    if (!isTrade(c)) return;
    const extras = c.targets.slice(0, -1).map((t) => t.p);
    if (which >= extras.length) {
      if (s.input !== "draw" || s.path.length < 2) return;
      const e = s.path[s.path.length - 1]!;
      return set({ path: setEnd(s.path, e.t, price, mkt(s).price) });
    }
    extras[which] = price;
    set({ targets: extras });
  },
  /** Exit −/+: +1 moves it further from entry (more room, smaller position), −1 closer. */
  nudgeExit(d: number) {
    const s = get();
    const c = calc(tradeInput(s));
    if (!isTrade(c)) return;
    const step = Math.max(0.0005, typicalMove(mkt(s).vol4h, c.tEnd) * 0.1);
    set({ undo: [...s.undo, snap(s)], stopPrice: c.stop * (1 - c.g * d * step) });
  },
  resetExit() {
    set((s) => ({ undo: [...s.undo, snap(s)], stopPrice: null }));
  },
  /** Add a target in the biggest gap between entry and the existing targets (up to 4 targets). */
  addTarget() {
    const s = get();
    const c = calc(tradeInput(s));
    if (!isTrade(c)) return;
    if (c.targets.length >= 4) return toast("Up to 4 targets");
    const pts = [c.entry, ...c.targets.map((t) => t.p)];
    let gi = 0;
    for (let i = 1; i < pts.length - 1; i++) if (Math.abs(pts[i + 1]! - pts[i]!) > Math.abs(pts[gi + 1]! - pts[gi]!)) gi = i;
    const mid = (pts[gi]! + pts[gi + 1]!) / 2;
    set({ undo: [...s.undo, snap(s)], targets: [...c.targets.slice(0, -1).map((t) => t.p), mid] });
  },
  removeTarget(i: number) {
    const s = get();
    const c = calc(tradeInput(s));
    if (!isTrade(c)) return;
    set({
      undo: [...s.undo, snap(s)],
      targets: c.targets
        .slice(0, -1)
        .map((t) => t.p)
        .filter((_p, j) => j !== i),
    });
  },
  nudgeTarget(d: number) {
    const s = get();
    if (s.input !== "draw" || s.path.length < 2) return toast("In quick pick the target follows your direction and time");
    const e = s.path[s.path.length - 1]!,
      m = mkt(s);
    set({ undo: [...s.undo, snap(s)], path: setEnd(s.path, e.t, e.p + d * m.price * 0.005, m.price) });
  },
  nudgeTime(d: number) {
    const s = get();
    if (s.input === "draw" && s.path.length > 1) {
      const e = s.path[s.path.length - 1]!;
      const step = s.span / 8;
      set({ undo: [...s.undo, snap(s)], path: setEnd(s.path, clamp(e.t + d * step, step, s.span), e.p, mkt(s).price) });
    } else {
      const i = clamp(HORIZONS.indexOf(s.horizon as (typeof HORIZONS)[number]) + d, 0, HORIZONS.length - 1);
      set({ horizon: HORIZONS[i]!, span: spanFor(HORIZONS[i]!) });
    }
  },
  /** Time range to the right of Now. Keeps the drawing if it still fits, otherwise clears it (undo restores). */
  setSpan(span: Span) {
    const s = get();
    const end = s.path[s.path.length - 1]?.t ?? 0;
    const keep = end <= span + 1e-6 && end >= span * 0.05;
    set(keep || !s.path.length ? { span } : { span, undo: [...s.undo, snap(s)], path: [], sheetOpen: false, ...FRESH });
    if (!keep && s.path.length) toast("Range changed, so the drawing was cleared. Undo brings it back.");
  },
  /** Steps the trade's collateral up or down through round amounts, starting from what the trade uses now. */
  nudgeSize(d: 1 | -1) {
    const s = get();
    const c = calc(tradeInput(s));
    const cur = isTrade(c) ? c.coll : s.size;
    if (d > 0 && isTrade(c) && c.cap === "vol")
      return toast(`${money(c.coll, 0)} at ${c.lev}× is the largest ${s.mkt} trade here: bigger orders would move the price.`);
    const max = Math.max(VENUE.minCollateral, Math.floor(maxColl(s)));
    const steps = [...new Set([10, 20, 25, 50, 75, 100, 150, 200, 250, 500, 750, 1000, 1500, 2000, 2500, 5000, 10000, max])]
      .filter((x) => x >= VENUE.minCollateral && x <= max)
      .sort((a, b) => a - b);
    const next = d > 0 ? steps.find((x) => x > cur + 0.5) : [...steps].reverse().find((x) => x < cur - 0.5);
    if (next == null)
      return toast(
        d > 0
          ? maxColl(s) < bal(s)
            ? `${money(LIVE_MAX_COLLATERAL, 0)} is the most one live trade can use for now.`
            : `That's your whole balance (${money(bal(s), 0)}).`
          : `${money(VENUE.minCollateral, 0)} is the smallest trade.`,
      );
    set({ size: next });
  },
  /** Collateral picked on the size slider (USD), kept within the venue minimum and the balance. */
  setSize(v: number) {
    const s = get();
    const max = Math.max(VENUE.minCollateral, Math.floor(maxColl(s)));
    set({ size: clamp(Math.round(v), VENUE.minCollateral, max) });
  },
  /** Leverage keeps the trade's exposure: a picked collateral is rescaled, so win and loss stay the same. */
  setLev(lev: number) {
    const s = get();
    if (s.lev === lev) return set({ lev });
    const max = Math.max(VENUE.minCollateral, Math.floor(maxColl(s)));
    set({ lev, size: clamp(Math.round((s.size * s.lev) / lev), VENUE.minCollateral, max) });
  },
  setRemind(on: boolean) {
    store.set("remind", on ? "on" : "off");
    set({ remind: on });
    // Ask for system notifications only from the switch itself (a user gesture), never on load.
    try {
      if (on && "Notification" in window && Notification.permission === "default") void Notification.requestPermission();
    } catch {}
  },
  set(p: Partial<State>) {
    set(p);
  },
};

/* ---------- orders (simulated venue) ---------- */
const newKey = () => `EP-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
let posSeq = 1;

export function startOrder() {
  const s = get();
  const c = calc(tradeInput(s));
  if (!isTrade(c)) return;
  if (!s.user) return set({ onb: 0, pendingTrade: true });
  if (c.belowMin) return toast(`The smallest trade on ${VENUE.label} is ${money(VENUE.minCollateral, 0)}. Raise the amount.`);
  if (s.venueMode === "live") return startLiveOrder(c, s);
  if (c.coll > s.trading) return toast("Not enough trading balance. Lower the amount or move funds in Account.");
  set({ order: { status: "confirm", c, sym: s.mkt, path: s.path.slice(), key: newKey(), step: 0 } });
}

async function startLiveOrder(c: Trade, s: State) {
  const bal = useAuth.getState().balances;
  // On Phoenix, USDC already in the Phoenix account counts too; only the rest moves from the wallet.
  const have = (bal?.usdc ?? 0) + (s.venueId === "phoenix" ? (s.phxFree ?? 0) : 0);
  if (s.venueId === "jupiter") {
    const { marketNotice, useStatus } = await import("./lib/status");
    const n = marketNotice(useStatus.getState(), s.mkt, c.dir, c.E);
    if (n?.tone === "stop") return toast(n.text);
  }
  if (bal && have < c.coll)
    return toast(`You have ${money(have)} USDC to trade with; this trade needs ${money(c.coll)}. Deposit in Account.`);
  try {
    const { livePrices, scaleToLive } = await import("./lib/live");
    const px = (await livePrices())[s.mkt];
    if (!px) return toast("No live price right now. Try again in a moment.");
    const o: Order = { status: "confirm", c, sym: s.mkt, path: s.path.slice(), key: newKey(), step: 0, live: true };
    set({ order: { ...o, liveLevels: scaleToLive(o, px, MARKETS[s.mkt]!.price) } });
  } catch (e) {
    toast(`We couldn't reach easy.perp just now. Check your connection and try again.`);
  }
}

const patchOrder = (o: Order, p: Partial<Order>) => {
  if (get().order?.key !== o.key) return null;
  const n = { ...get().order!, ...p };
  set({ order: n });
  return n;
};

export function runOrder() {
  const o = get().order;
  if (!o || o.status === "running" || o.status === "done") return; // duplicate guard
  if (o.live) {
    set({ order: { ...o, status: "running", step: 0 } });
    if (get().venueId === "phoenix") import("./lib/phoenix").then((m) => m.runPhoenix({ ...o, status: "running" }));
    else import("./lib/live").then((m) => m.runLive({ ...o, status: "running" }));
    return;
  }
  const willFail = get().failNext;
  set((s) => ({ order: { ...o, status: "running", step: 0 }, trading: s.trading - o.c.coll, failNext: false }));
  const advance = () => {
    const cur = get().order;
    if (!cur || cur.key !== o.key) return;
    if (willFail && cur.step === 2) {
      set((s) => ({ order: { ...cur, status: "failed", failAt: 2 }, trading: s.trading + cur.c.coll }));
      return;
    }
    const step = cur.step + 1;
    if (step >= 3) {
      const done = patchOrder(cur, { status: "done", step: 4, fillPrice: cur.c.entry })!;
      openPosition(done);
      return;
    }
    patchOrder(cur, { step });
    setTimeout(advance, step === 2 && cur.c.entryMode === "dip" ? 1800 : 900);
  };
  setTimeout(advance, 900);
}

export function retryOrder() {
  const o = get().order;
  if (!o) return;
  set({ order: { ...o, status: "confirm", key: newKey(), error: undefined, failAt: undefined } });
  runOrder();
}

export function openPosition(o: Order) {
  const c = o.c,
    m = MARKETS[o.sym]!,
    id = posSeq++;
  const entry = c.entry,
    shift = entry - m.price;
  const src = o.path.length ? o.path : c.path;
  const path = src.map((q) => ({ t: q.t, p: q.p + shift }));
  const hist = m.hist.filter((h) => h.t >= -2.2).map((h) => ({ t: h.t, p: h.p + shift }));
  const p: Position = {
    id,
    sym: o.sym,
    dir: c.dir,
    g: c.g,
    entryPrice: entry,
    E: c.E,
    coll: c.coll,
    lev: c.lev,
    stop: c.stop,
    target: c.target,
    liq: c.liq,
    tEnd: c.tEnd,
    timed: get().timed,
    path,
    hist,
    feeOpen: c.feeOpen,
    carryPaid: 0,
    carryN: 0,
    rate: carryRate(m, c.g, VENUE),
    targets: c.targets.map((t) => ({ ...t, hit: false })),
    tNow: 0,
    tick: 0,
    state: "open",
    base: 14 * 60 + 32,
    actual: makeActual(entry, path, 1000 + id * 37),
    remind: get().remind,
  };
  set((s) => ({ positions: [...s.positions, p], path: [], undo: [], ...FRESH, sheetOpen: false }));
  return p;
}

const REASON: Record<ExitReason, string> = {
  exit: "Planned exit",
  target: "Target reached",
  manual: "You closed it",
  time: "Time exit",
  liq: "Forced close",
};

function makeReceipt(p: Position, exitP: number, reason: ExitReason): Receipt {
  const r = settle(
    {
      g: p.g,
      E: p.E,
      entryPrice: p.entryPrice,
      coll: p.coll,
      feeOpen: p.feeOpen,
      carryPaid: p.carryPaid,
      // Targets already reached closed their share earlier (the last one, if reached, is the final close).
      partials: p.targets.filter((t, i) => t.hit && !(reason === "target" && i === p.targets.length - 1)),
    },
    exitP,
    reason,
    VENUE,
  );
  return {
    ...r,
    id: p.id,
    sym: p.sym,
    dir: p.dir,
    entry: p.entryPrice,
    E: p.E,
    path: p.path,
    actual: p.actual.slice(0, p.tick + 1),
    hist: p.hist,
    stop: p.stop,
    target: p.target,
    reasonLbl: REASON[reason],
    closedClock: clock(p.tNow, p.base),
    base: p.base,
  };
}

export function closePos(id: number, reason: ExitReason) {
  const p = get().positions.find((x) => x.id === id);
  if (!p || p.state !== "open") return;
  set((s) => ({ positions: s.positions.map((x) => (x.id === id ? { ...x, state: "exit" } : x)) }));
  setTimeout(() => {
    const cur = get().positions.find((x) => x.id === id);
    if (!cur) return;
    const exitP = reason === "exit" ? cur.stop : reason === "target" ? cur.target : cur.actual[cur.tick]!.p;
    const r = makeReceipt(cur, exitP, reason);
    set((s) => ({
      receipts: [...s.receipts, r],
      trading: s.trading + r.returned,
      positions: s.positions.filter((x) => x.id !== id),
    }));
    tradeClosed({
      sym: cur.sym,
      right: cur.g * (r.exit - cur.entryPrice) > 0,
      net: r.net,
      remind: !!cur.remind,
      receiptId: r.id,
    });
  }, 1100);
}

/** A trade closed (demo or live): add it to the record of reads, and tell the user if they asked to be reminded. */
export function tradeClosed(t: { sym: string; right: boolean; net: number; remind: boolean; receiptId?: number; at?: number }) {
  noteRead({ sym: t.sym, right: t.right, at: t.at ?? Date.now(), src: "trade" });
  const where = t.receiptId != null ? "Open it to see why." : "See it in Positions.";
  if (!t.remind) return toast(`${t.sym} trade closed · ${sgn(t.net)}`, 5000, t.receiptId);
  const msg = `${t.sym} closed: your read was ${t.right ? "right" : "wrong"} · ${sgn(t.net)}`;
  toast(`${msg}. ${where}`, 9000, t.receiptId);
  try {
    // Quiet hours: no system notification between 22:00 and 08:00 local time; the in-app toast still waits.
    const h = new Date().getHours();
    const quiet = h >= 22 || h < 8;
    if (!quiet && document.hidden && "Notification" in window && Notification.permission === "granted")
      new Notification("easy.perp", { body: msg });
  } catch {}
}

/** Demo clock: 1 real second ≈ 3 market minutes (×180). */
let last = performance.now();
setInterval(() => {
  const now = performance.now(),
    dt = (now - last) / 1000;
  last = now;
  const s = get();
  if (!s.positions.some((p) => p.state === "open")) return;
  const closes: [number, ExitReason][] = [];
  const positions = s.positions.map((p) => {
    if (p.state !== "open") return p;
    const prevH = Math.floor(p.tNow);
    const tNow = Math.min(7.9, p.tNow + dt * 0.05);
    const tick = Math.min(p.actual.length - 1, Math.floor(tNow * 30));
    let { carryPaid, carryN } = p;
    const open = 1 - p.targets.reduce((a, t) => a + (t.hit ? t.share : 0), 0);
    if (Math.floor(tNow) > prevH) {
      carryPaid += p.E * open * p.rate; // borrow only on the part still open
      carryN++;
    }
    const q = p.actual[tick]!.p;
    // Each target reached closes its share.
    const targets = p.targets.map((t) => (!t.hit && p.g * (q - t.p) >= 0 ? { ...t, hit: true } : t));
    const newHits = targets.filter((t, i) => t.hit && !p.targets[i]!.hit).length;
    if (p.g * (q - p.stop) <= 0) closes.push([p.id, "exit"]);
    else if (targets.every((t) => t.hit)) closes.push([p.id, "target"]);
    else if (p.timed && tNow >= p.tEnd) closes.push([p.id, "time"]);
    else if (newHits) toast(`${p.sym}: target reached, ${Math.round(newHits * targets[0]!.share * 100)}% closed`);
    return { ...p, tNow, tick, carryPaid, carryN, targets };
  });
  set({ positions });
  for (const [id, r] of closes) closePos(id, r);
}, 250);

/* ---------- onboarding & account (simulated) ---------- */
export const account = {
  signIn() {
    set({ onb: 0 });
  },
  /** Google sign-in: Privy when configured (redirects to Google and back), otherwise simulated. */
  google() {
    if (AUTH_MODE === "privy") {
      useAuth
        .getState()
        .api?.signIn()
        .catch((e) => toast(`Sign-in failed: ${(e as Error).message}`));
      return;
    }
    set({ user: { name: "Demo trader" }, onb: 1 });
  },
  async signOut() {
    if (AUTH_MODE === "privy") await useAuth.getState().api?.signOut();
    account.reset("Signed out");
  },
  /** Demo trading funds (trades stay simulated until live trading ships). */
  demoFunds(amt = 100) {
    set((s) => ({ trading: s.trading + amt }));
    toast(`${money(amt, 0)} demo funds added to your trading balance`);
  },
  addFunds() {
    const amt = get().onbFund;
    set((s) => ({ wallet: { ...s.wallet, usdc: s.wallet.usdc + amt } }));
    setTimeout(() => {
      set((s) => ({ wallet: { ...s.wallet, usdc: s.wallet.usdc - amt }, trading: s.trading + amt, onb: 3 }));
      toast(`${money(amt, 0)} demo USDC moved to your trading balance`);
    }, 700);
  },
  finishOnboarding() {
    const pending = get().pendingTrade && get().path.length > 0;
    const earning = get().product === "earn";
    set({ onb: null, ...(earning ? {} : { tab: "trade" as Tab }), tool: "draw", input: "draw", pendingTrade: false });
    if (pending) startOrder();
  },
  move(from: "wallet" | "trading") {
    const s = get();
    if (from === "wallet") {
      const amt = Math.min(100, Math.floor(s.wallet.usdc));
      set({ wallet: { ...s.wallet, usdc: s.wallet.usdc - amt }, trading: s.trading + amt });
    } else {
      const amt = Math.min(100, Math.floor(s.trading));
      set({ wallet: { ...s.wallet, usdc: s.wallet.usdc + amt }, trading: s.trading - amt });
    }
  },
  deposit() {
    set((s) => ({ wallet: { ...s.wallet, usdc: s.wallet.usdc + 100 } }));
    toast("$100 demo USDC added to your wallet");
  },
  withdraw() {
    const amt = Math.min(100, get().wallet.usdc);
    set((s) => ({ wallet: { ...s.wallet, usdc: s.wallet.usdc - amt } }));
    toast(`${money(amt, 0)} sent out of the demo wallet`);
  },
  reset(msg: string) {
    set({
      user: null,
      trading: 0,
      wallet: { ...get().wallet, usdc: 0 },
      positions: [],
      receipts: [],
      path: [],
      undo: [],
      tab: "trade",
    });
    toast(msg);
  },
};

/* ---------- practice ---------- */
export const practice = {
  pushUndo() {
    setPrac({ undo: [...get().prac.undo, get().prac.path] });
  },
  commit(path: Pt[], fresh: boolean) {
    setPrac(fresh ? { path, entryMode: "now", exitMode: "tight" } : { path });
  },
  undo() {
    const u = get().prac.undo;
    if (u.length) setPrac({ path: u[u.length - 1]!, undo: u.slice(0, -1) });
  },
  clear() {
    const p = get().prac;
    setPrac({ undo: [...p.undo, p.path], path: [] });
  },
  setVariant(v: "dip" | "wide" | "keep") {
    setPrac(
      v === "dip"
        ? { entryMode: "dip", exitMode: "tight" }
        : v === "wide"
          ? { exitMode: "wide", entryMode: "now" }
          : { entryMode: "now", exitMode: "tight" },
    );
  },
  scenario(i: number) {
    setPrac({ i, path: [], undo: [], phase: "draw", reveal: 0, result: null });
  },
  next() {
    practice.scenario((get().prac.i + 1) % SCENARIOS.length);
  },
  redraw() {
    setPrac({ phase: "draw", reveal: 0, path: [], result: null });
  },
  replay(v: "dip" | "wide" | "keep") {
    practice.setVariant(v);
    practice.reveal();
  },
  reveal() {
    const c = calc(pracInput());
    if (!isTrade(c)) return;
    const s = scn();
    setPrac({ phase: "reveal", reveal: 0 });
    const o = practiceOutcome(c, s, VENUE),
      end = s.actual[s.actual.length - 1]!;
    const finish = () => {
      const pr = get().prac;
      const dirRight = c.g * (end.p - s.price) > 0;
      const targetHit = s.actual.some((q) => c.g * (q.p - c.target) >= 0);
      const streak = o.net > 0 ? pr.streak + 1 : 0;
      const hist = [{ id: s.id, sym: s.sym, title: s.title, net: o.net, dirRight, at: Date.now() }, ...pr.hist].slice(0, 20);
      store.set("pracHist", JSON.stringify(hist));
      noteRead({ sym: s.sym, right: dirRight, at: Date.now(), src: "practice" });
      markDay();
      setPrac({
        hist,
        phase: "done",
        reveal: 6,
        played: pr.played + 1,
        streak,
        best: Math.max(pr.best, streak),
        result: { o, dirRight, targetHit },
      });
    };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
    const t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / 2600);
      setPrac({ reveal: 6 * k });
      if (k < 1) requestAnimationFrame(step);
      else finish();
    };
    requestAnimationFrame(step);
  },
};

/* ---------- QA hook: #shot=light,phone,signed,drawn,order,filling,pos,receipt,prac,pracdone,onb2,quick,sheet,updown ---------- */
export function applyShot(list: string[]) {
  const has = (k: string) => list.includes(k);
  if (has("light")) set({ mode: "light" });
  if (has("phone")) set({ device: "phone" });
  if (has("phone360")) set({ device: "phone360" });
  if (["signed", "pos", "receipt", "order", "filling"].some(has)) set({ user: { name: "Demo trader" }, trading: 500 });
  if (["drawn", "order", "filling", "pos", "receipt"].some(has)) actions.sample();
  if (has("wide")) set({ exitMode: "wide" });
  if (has("sigs")) set({ sigOpen: true });
  if (has("updown")) set({ input: "updown" });
  if (has("sheet")) set({ sheetOpen: true });
  if (has("quick")) set({ quick: true });
  if (has("order")) startOrder();
  if (has("filling")) {
    startOrder();
    const o = get().order!;
    set((s) => ({ order: { ...o, status: "running", step: 2 }, trading: s.trading - o.c.coll }));
  }
  if (has("pos") || has("receipt")) {
    startOrder();
    const o = get().order!;
    set((s) => ({ trading: s.trading - o.c.coll, order: null }));
    const p = openPosition({ ...o, status: "done", fillPrice: o.c.entry });
    const upd = { ...p, tNow: 1.6, tick: 48, carryPaid: p.E * p.rate, carryN: 1 };
    set({ positions: [upd], tab: "positions" });
    if (has("receipt")) {
      const q = { ...upd, tNow: 2.1, tick: 63 };
      const r = makeReceipt(q, q.actual[q.tick]!.p, "manual");
      set((s) => ({ receipts: [r], trading: s.trading + r.returned, positions: [], receiptId: r.id }));
    }
  }
  if (has("prac") || has("pracdone")) {
    const s = SCENARIOS[0]!,
      P = s.price,
      A: [number, number][] = [
        [0, 1],
        [0.6, 0.99],
        [1.4, 0.975],
        [2.4, 1.0],
        [4, 1.06],
      ];
    const path: Pt[] = [];
    for (let t = 0; t <= 4.001; t += 0.25) path.push({ t, p: P * cosI(A, t) });
    set({ tab: "practice" });
    setPrac({ path });
    if (has("pracdone")) practice.reveal();
  }
  const ob = list.find((k) => /^onb\d$/.test(k));
  if (ob) {
    const n = +ob.slice(3);
    set({ onb: n, ...(n > 0 ? { user: { name: "Demo trader" } } : {}) });
  }
}
