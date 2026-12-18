/* Predict (Up/Down markets) client state: every coin and length's open and running market, your balance and
   results. Play money for now; the server keeps the balance. */
import type { Outcome, PredictLen, PredictSym, Side } from "@easyperp/core";
import { create } from "zustand";
import { toast } from "../store";
import { api } from "./api";
import { crowdWritable } from "./crowd";

export type MarketView = {
  id: string;
  startAt: number;
  endAt: number;
  lockAt: number;
  up: number;
  down: number;
  players: number;
  pays: { up: number | null; down: number | null };
  mine: { side: Side; amount: number } | null;
};
export type Board = { sym: PredictSym; len: PredictLen; open: MarketView; running: MarketView & { startPrice: number | null } };
export type HistoryRow = {
  market: string;
  side: Side;
  amount: number;
  payout: number | null;
  outcome: Outcome | null;
  startPrice: number | null;
  endPrice: number | null;
  settled: boolean;
  endAt: number;
};
export interface PredictState {
  money: "play";
  now: number;
  feeBps: number;
  minStake: number;
  maxStake: number;
  boards: Board[];
  me: { balance: number; topUpAt: number | null; canTopUp: boolean; history: HistoryRow[] } | null;
}

interface PState {
  data: PredictState | null;
  offline: boolean;
  /** Server clock minus ours, so countdowns match the server's lock times. */
  skew: number;
  /** Market id being joined right now. */
  busy: string | null;
  prices: Record<string, number>;
}

export const usePredict = create<PState>(() => ({ data: null, offline: false, skew: 0, busy: null, prices: {} }));
const set = usePredict.setState;

export async function loadPredict() {
  try {
    const t = Date.now();
    const d = await api<PredictState>("/predict");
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

export const predict = {
  async enter(market: string, side: Side, amount: number) {
    if (!crowdWritable()) return toast("Sign in to join a market.");
    set({ busy: market });
    try {
      await api("/predict/entry", { method: "POST", json: { market, side, amount } });
      toast(`You're in on ${side === "up" ? "Up" : "Down"}.`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      set({ busy: null });
      await loadPredict();
    }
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
