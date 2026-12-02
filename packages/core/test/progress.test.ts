import { describe, expect, it } from "vitest";
import { applyProgress, BADGE_XP, levelOf, NEW_PROGRESS, type Progress, type ProgressEvent } from "../src/progress";

const run = (events: ProgressEvent[], s: Progress = NEW_PROGRESS) => events.reduce((a, e) => applyProgress(a, e).state, s);

describe("progress", () => {
  it("first trade gives XP and a badge once", () => {
    const a = applyProgress(NEW_PROGRESS, { k: "open" });
    expect(a).toMatchObject({ gained: 10 + BADGE_XP, badges: ["first_fill"] });
    expect(applyProgress(a.state, { k: "open" })).toMatchObject({ gained: 10, badges: [] });
  });
  it("rewards targets and planned exits, not just profit", () => {
    expect(applyProgress(run([{ k: "open" }]), { k: "close", net: 5, reason: "target" }).gained).toBe(20 + 30 + BADGE_XP);
    // A loss at the planned exit still earns something: the plan worked.
    expect(applyProgress(NEW_PROGRESS, { k: "close", net: -4, reason: "exit" }).gained).toBe(10 + BADGE_XP);
    expect(applyProgress(NEW_PROGRESS, { k: "close", net: -4, reason: "manual" }).gained).toBe(0);
  });
  it("hat-trick needs three profitable closes in a row", () => {
    const win = { k: "close", net: 1, reason: "manual" } as const;
    const loss = { k: "close", net: -1, reason: "manual" } as const;
    expect(run([win, win, loss, win]).badges).not.toContain("hat_trick");
    expect(run([win, loss, win, win, win]).badges).toContain("hat_trick");
  });
  it("practice, crowd and daily badges", () => {
    const s = run([
      { k: "practice", win: true, streak: 3 },
      { k: "post" },
      { k: "take" },
      { k: "taken" },
      { k: "daily", rank: 2, players: 10 },
    ]);
    expect(s.badges.sort()).toEqual(["daily_player", "daily_podium", "followed", "on_record", "sharp_eye", "tailgater"]);
    // A podium in a 2-player contest doesn't count.
    expect(run([{ k: "daily", rank: 1, players: 2 }]).badges).toEqual(["daily_player"]);
  });
  it("levels", () => {
    expect(levelOf(0)).toMatchObject({ n: 1, name: "Rookie", next: 60, frac: 0 });
    expect(levelOf(90)).toMatchObject({ n: 2, frac: 1 / 3 });
    expect(levelOf(5000)).toMatchObject({ name: "Legend", next: null, frac: 1 });
    expect(applyProgress({ xp: 55, badges: ["first_fill"], winRun: 0 }, { k: "open" }).levelUp).toBe(true);
  });
});
