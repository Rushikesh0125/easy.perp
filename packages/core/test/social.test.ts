import { describe, expect, it } from "vitest";
import { checkHandle, checkIdeaShape, handleFromHash, weekOf } from "../src/social";

const up = [
  { t: 0, r: 1 },
  { t: 1, r: 0.99 },
  { t: 4, r: 1.03 },
];

describe("idea shapes", () => {
  it("accepts a valid drawing and reports its horizon", () => {
    const c = checkIdeaShape(up, "up");
    expect(c.ok && c.horizon).toBe(4);
  });
  it("forces the start to {0, 1}", () => {
    const c = checkIdeaShape([{ t: 0, r: 1.0004 }, ...up.slice(1)], "up");
    expect(c.ok && c.shape[0]).toEqual({ t: 0, r: 1 });
  });
  it.each([
    ["wrong direction", up, "down", /wrong side/],
    ["bad dir", up, "sideways", /dir/],
    ["not an array", { t: 0 }, "up", /array/],
    ["one point", [{ t: 0, r: 1 }], "up", /2 to/],
    [
      "late start",
      [
        { t: 0.5, r: 1 },
        { t: 1, r: 1.1 },
      ],
      "up",
      /start at t=0/,
    ],
    [
      "time going back",
      [
        { t: 0, r: 1 },
        { t: 2, r: 1.1 },
        { t: 1, r: 1.2 },
      ],
      "up",
      /forward/,
    ],
    [
      "too long",
      [
        { t: 0, r: 1 },
        { t: 30, r: 1.1 },
      ],
      "up",
      /24h/,
    ],
    [
      "too far",
      [
        { t: 0, r: 1 },
        { t: 1, r: 3 },
      ],
      "up",
      /too far/,
    ],
    [
      "flat",
      [
        { t: 0, r: 1 },
        { t: 1, r: 1.0001 },
      ],
      "up",
      /flat/,
    ],
    [
      "NaN",
      [
        { t: 0, r: 1 },
        { t: 1, r: "x" },
      ],
      "up",
      /numeric/,
    ],
    ["too many points", Array.from({ length: 81 }, (_x, i) => ({ t: i * 0.1, r: 1 + i * 0.001 })), "up", /2 to 80/],
  ])("refuses %s", (_name, shape, dir, err) => {
    const c = checkIdeaShape(shape, dir);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.error).toMatch(err as RegExp);
  });
});

describe("leaderboard week", () => {
  it("starts on Monday 00:00 UTC", () => {
    const wk = weekOf(Date.UTC(2026, 11, 3, 15)); // Thursday 3 Dec 2026
    expect(new Date(wk.start).toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(wk.ends - wk.start).toBe(7 * 86_400_000);
  });
  it("Monday midnight belongs to the new week", () => {
    expect(weekOf(Date.UTC(2026, 10, 30)).start).toBe(Date.UTC(2026, 10, 30));
  });
});

describe("handles", () => {
  it("are stable for a hash and change with the attempt", () => {
    const h = new Uint8Array([3, 5, 7, 9]);
    expect(handleFromHash(h)).toBe(handleFromHash(h));
    expect(handleFromHash(h, 1)).not.toBe(handleFromHash(h));
    expect(handleFromHash(h)).toMatch(/^[a-z]+\d+$/);
  });
});

describe("chosen handles", () => {
  it.each([
    ["@Wick_Hunter", "wick_hunter"],
    ["  steady42 ", "steady42"],
  ])("accepts %s", (raw, want) => expect(checkHandle(raw)).toEqual({ ok: true, handle: want }));
  it.each(["ab", "1abc", "has space", "x".repeat(21), "admin", "You", "emoji🙂"])("refuses %s", (raw) =>
    expect(checkHandle(raw).ok).toBe(false),
  );
});
