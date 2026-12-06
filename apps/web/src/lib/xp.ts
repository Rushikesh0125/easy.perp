/* XP, levels and badges on this device. Listens to the app (trades opened and closed, practice rounds) and is told
   about Crowd and Daily Chart actions. Rules live in @easyperp/core (progress.ts). */
import { applyProgress, BADGES, levelOf, NEW_PROGRESS, type Progress, type ProgressEvent } from "@easyperp/core";
import { create } from "zustand";
import { toast, useApp } from "../store";

const KEY = "ep.progress";
function load(): Progress {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (v && typeof v.xp === "number" && Array.isArray(v.badges)) return { ...NEW_PROGRESS, ...v };
  } catch {}
  return NEW_PROGRESS;
}
function save(p: Progress) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {}
}

export const useProgress = create<Progress>(load);

/** Records an event; toasts new badges and level-ups. */
export function award(e: ProgressEvent) {
  const r = applyProgress(useProgress.getState(), e);
  if (!r.gained && !r.badges.length) return;
  useProgress.setState(r.state, true);
  save(r.state);
  // Let the action's own toast show first, then celebrate.
  const lines = [
    ...r.badges.map((b) => `Badge: ${BADGES[b]!.name}`),
    ...(r.levelUp ? [`Level ${levelOf(r.state.xp).n}: ${levelOf(r.state.xp).name}`] : []),
  ];
  if (!lines.length) return;
  // A trade's result (it links to the receipt) stays up until it clears; the celebration waits its turn (at most ~12s).
  const show = (tries: number) => {
    if (useApp.getState().toast?.receiptId != null && tries > 0) return setTimeout(() => show(tries - 1), 1000);
    toast(`${lines.join(" · ")} · +${r.gained} XP`, 4000);
  };
  setTimeout(() => show(10), 1800);
}

export function resetProgress() {
  useProgress.setState(NEW_PROGRESS, true);
  save(NEW_PROGRESS);
}

/* Trades and practice in the app store. */
useApp.subscribe((s, prev) => {
  if (s.positions.length > prev.positions.length) {
    const before = new Set(prev.positions.map((p) => p.id));
    for (const p of s.positions) if (!before.has(p.id)) award({ k: "open" });
  }
  if (s.receipts.length > prev.receipts.length) {
    for (const r of s.receipts.slice(prev.receipts.length)) award({ k: "close", net: r.net, reason: r.reason });
  }
  if (s.prac.played > prev.prac.played && s.prac.result)
    award({ k: "practice", win: s.prac.result.o.net > 0, streak: s.prac.streak });
});
