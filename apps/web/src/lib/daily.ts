/* Daily Chart client state: the open contest (your drawing) and the latest locked one (live or results). */
import { checkDailyShape, type DailyShape } from "@easyperp/core";
import { create } from "zustand";
import { toast } from "../store";
import { api } from "./api";
import { crowdWritable } from "./crowd";
import { award } from "./xp";

export interface DailyState {
  sym: string;
  hours: number;
  open: { day: string; lockAt: number; endAt: number; players: number; mine: DailyShape | null };
  latest: {
    day: string;
    lockAt: number;
    endAt: number;
    phase: "live" | "scoring" | "settled";
    players: number;
    lockPrice: number | null;
    actual: DailyShape | null;
    top: { handle: string; accuracy: number; rank: number; me: boolean }[];
    me: { shape: DailyShape; rank: number | null; accuracy: number | null } | null;
  };
}

interface DState {
  data: DailyState | null;
  /** The server couldn't be reached. */
  offline: boolean;
  /** Your unsaved drawing for the open contest. */
  draft: DailyShape | null;
  saving: boolean;
}

export const useDaily = create<DState>(() => ({ data: null, offline: false, draft: null, saving: false }));
const set = useDaily.setState;

const AWARDED = "ep.daily.awarded";
/** XP once per finished contest you played. */
function awardOnce(d: DailyState) {
  const me = d.latest.me;
  if (d.latest.phase !== "settled" || !me) return;
  try {
    const seen: string[] = JSON.parse(localStorage.getItem(AWARDED) ?? "[]");
    if (seen.includes(d.latest.day)) return;
    localStorage.setItem(AWARDED, JSON.stringify([...seen.slice(-30), d.latest.day]));
  } catch {
    return;
  }
  award({ k: "daily", rank: me.rank, players: d.latest.players });
}

export async function loadDaily() {
  try {
    const d = await api<DailyState>("/daily");
    set({ data: d, offline: false });
    awardOnce(d);
  } catch {
    set({ offline: true });
  }
}

export const daily = {
  setDraft(draft: DailyShape | null) {
    set({ draft });
  },
  async save() {
    const { draft } = useDaily.getState();
    if (!draft) return;
    if (!crowdWritable()) return toast("Sign in with Google to enter the Daily Chart.");
    const chk = checkDailyShape(draft);
    if (!chk.ok) return toast(`Can't enter this drawing: ${chk.error}.`);
    set({ saving: true });
    try {
      await api("/daily/entry", { method: "POST", json: { shape: chk.shape } });
      set({ draft: null });
      toast("You're in. You can redraw until it locks.");
      await loadDaily();
    } catch (e) {
      toast(`Couldn't save: ${(e as Error).message}`);
    } finally {
      set({ saving: false });
    }
  },
};
