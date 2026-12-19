/* Predict client state: draw-the-line markets, your balance and results. Play money for now; the
   server keeps the balance. */
import type { Candle, LineShape, PredictSym } from "@easyperp/core";
import { create } from "zustand";
import { toast } from "../store";
import { api } from "./api";
import { crowdWritable } from "./crowd";

type Times = { id: string; openAt: number; startAt: number; endAt: number; lockAt: number };
export type LineView = Times & {
  pot: number;
  players: number;
  mine: { amount: number; shape: LineShape | null } | null;
  startPrice: number | null;
  actual: LineShape | null;
  standing: { median: number; myAccuracy: number | null; myRank: number | null } | null;
  crowd: LineShape[];
  top: { who: string; accuracy: number; me: boolean; rank: number }[];
};
export type HistoryRow = {
  market: string;
  sym: string | null;
  len: number | null;
  amount: number;
  payout: number | null;
  accuracy: number | null;
  rank: number | null;
  players: number | null;
  outcome: string | null;
  startPrice: number | null;
  endPrice: number | null;
  settled: boolean;
  endAt: number;
};
export interface PredictState {
  money: "play";
  now: number;
  feeBps: number;
  minLinePlayers: number;
  sym: PredictSym;
  lineLen: number;
  candles: Record<"60" | "300", Candle[]>;
  line: { open: LineView; running: LineView };
  me: { balance: number; topUpAt: number | null; canTopUp: boolean; history: HistoryRow[] } | null;
}
export type Focus = { sym: PredictSym; lineLen: number };

interface PState {
  data: PredictState | null;
  offline: boolean;
  /** Server clock minus ours, so countdowns match the server's lock times. */
  skew: number;
  /** Market id being joined right now. */
  busy: string | null;
  prices: Record<string, number>;
  /** Unsaved drawings, by line market id. */
  drafts: Record<string, LineShape>;
  /** What the screen is looking at. */
  focus: Focus;
  /** Local clock, ticking once a second while the screen is open. */
  tick: number;
}

export const usePredict = create<PState>(() => ({
  data: null,
  offline: false,
  skew: 0,
  busy: null,
  prices: {},
  drafts: {},
  focus: { sym: "SOL", lineLen: 60 },
  tick: Date.now(),
}));
const set = usePredict.setState;

export async function loadPredict() {
  try {
    const t = Date.now();
    const f = usePredict.getState().focus;
    const d = await api<PredictState>(`/predict?sym=${f.sym}&line=${f.lineLen}`);
    // A reply for an older focus (the user switched meanwhile) is dropped.
    const g = usePredict.getState().focus;
    if (g.sym !== d.sym || g.lineLen !== d.lineLen) return;
    set({ data: d, offline: false, skew: d.now - (t + Date.now()) / 2 });
  } catch {
    set({ offline: true });
  }
}

export async function loadPrices() {
  try {
    set({ prices: (await api<{ prices: Record<string, number> }>("/prices")).prices });
  } catch {
    /* keep the last prices */
  }
}

async function join(market: string, body: Record<string, unknown>, done: string) {
  if (!crowdWritable()) return toast("Sign in to join a market.");
  set({ busy: market });
  try {
    await api("/predict/entry", { method: "POST", json: { market, ...body } });
    toast(done);
    return true;
  } catch (e) {
    toast((e as Error).message);
    return false;
  } finally {
    set({ busy: null });
    await loadPredict();
  }
}

export const predict = {
  /** Changes the coin or market length, and reloads. */
  focus(f: Partial<Focus>) {
    const was = usePredict.getState().focus;
    const next = { ...was, ...f };
    set({ focus: next });
    if (next.sym !== was.sym || next.lineLen !== was.lineLen) {
      set({ data: null });
      void loadPredict();
    }
  },
  setDraft(market: string, shape: LineShape | null) {
    const drafts = { ...usePredict.getState().drafts };
    if (shape) drafts[market] = shape;
    else delete drafts[market];
    set({ drafts });
  },
  async draw(market: string, amount: number | undefined) {
    const shape = usePredict.getState().drafts[market];
    if (!shape) return;
    const ok = await join(
      market,
      { shape, ...(amount ? { amount } : {}) },
      amount ? "You're in. You can redraw until it starts." : "Drawing updated.",
    );
    if (ok) predict.setDraft(market, null);
  },
  async topUp() {
    try {
      await api("/predict/topup", { method: "POST" });
      toast("Topped up to $100 of play money.");
    } catch (e) {
      toast((e as Error).message);
    }
    await loadPredict();
  },
};
