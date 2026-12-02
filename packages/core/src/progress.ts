/* XP, levels and badges. Rewards good habits (sticking to a planned exit, reaching targets, practice, sharing and
   playing the Daily Chart), never size, leverage or trade count on its own. Pure: the app feeds events and stores
   the state. */

export type ProgressEvent =
  | { k: "open" }
  | { k: "close"; net: number; reason: "exit" | "target" | "manual" | "time" | "liq" }
  | { k: "practice"; win: boolean; streak: number }
  | { k: "post" }
  | { k: "take" }
  | { k: "taken" }
  | { k: "daily"; rank: number | null; players: number };

export interface Progress {
  xp: number;
  badges: string[];
  /** Profitable closes in a row. */
  winRun: number;
}

export const NEW_PROGRESS: Progress = { xp: 0, badges: [], winRun: 0 };

export const BADGES: Record<string, { name: string; how: string }> = {
  first_fill: { name: "First fill", how: "Open your first trade." },
  called_it: { name: "Called it", how: "Close a trade at its target." },
  hat_trick: { name: "Hat-trick", how: "Three profitable trades in a row." },
  on_plan: { name: "Stuck to the plan", how: "Let a trade close at your planned exit." },
  sharp_eye: { name: "Sharp eye", how: "Win 3 practice rounds in a row." },
  on_record: { name: "On the record", how: "Post an idea to Crowd." },
  tailgater: { name: "Tailgater", how: "Take someone's idea." },
  followed: { name: "Followed", how: "Someone takes your idea." },
  daily_player: { name: "Daily player", how: "Enter the Daily Chart." },
  daily_podium: { name: "Podium", how: "Finish top 3 in a Daily Chart." },
};
export const BADGE_XP = 25;

export const LEVELS = [
  { at: 0, name: "Rookie" },
  { at: 60, name: "Doodler" },
  { at: 150, name: "Chartist" },
  { at: 300, name: "Swing trader" },
  { at: 500, name: "Sharp" },
  { at: 800, name: "Oracle" },
  { at: 1200, name: "Legend" },
];

/** Level for an XP total: number (1-based), name, and progress to the next level (0–1, 1 at the top). */
export function levelOf(xp: number) {
  let i = 0;
  while (i + 1 < LEVELS.length && xp >= LEVELS[i + 1]!.at) i++;
  const cur = LEVELS[i]!;
  const next = LEVELS[i + 1];
  return {
    n: i + 1,
    name: cur.name,
    next: next ? next.at : null,
    frac: next ? (xp - cur.at) / (next.at - cur.at) : 1,
  };
}

/** Applies one event: returns the new state, XP gained (including badge bonuses), new badges and whether the level
 *  went up. */
export function applyProgress(s: Progress, e: ProgressEvent) {
  let xp = 0;
  let winRun = s.winRun;
  const earn: string[] = [];
  const badge = (id: string) => {
    if (!s.badges.includes(id) && !earn.includes(id)) earn.push(id);
  };
  switch (e.k) {
    case "open":
      xp += 10;
      badge("first_fill");
      break;
    case "close":
      if (e.net > 0) {
        xp += 20;
        winRun++;
      } else winRun = 0;
      if (e.reason === "target") {
        xp += 30;
        badge("called_it");
      }
      if (e.reason === "exit") {
        xp += 10; // the plan did its job, win or lose
        badge("on_plan");
      }
      if (winRun >= 3) badge("hat_trick");
      break;
    case "practice":
      xp += 5 + (e.win ? 10 : 0);
      if (e.streak >= 3) badge("sharp_eye");
      break;
    case "post":
      xp += 10;
      badge("on_record");
      break;
    case "take":
      xp += 5;
      badge("tailgater");
      break;
    case "taken":
      xp += 15;
      badge("followed");
      break;
    case "daily":
      xp += 15;
      badge("daily_player");
      if (e.rank !== null && e.rank <= 3 && e.players >= 3) {
        xp += 50;
        badge("daily_podium");
      }
      break;
  }
  xp += earn.length * BADGE_XP;
  const next: Progress = { xp: s.xp + xp, badges: [...s.badges, ...earn], winRun };
  return { state: next, gained: xp, badges: earn, levelUp: levelOf(next.xp).n > levelOf(s.xp).n };
}
