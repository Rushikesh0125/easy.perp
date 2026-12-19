/* Draw-the-line markets against a real SQLite database built from the migrations, with a fake price source. */
import type { DatabaseSync } from "node:sqlite";
import { type Candle, marketsAt, USD } from "@easyperp/core";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { enter, PLAY_GRANT, type PriceSource, predictState, settleDue, topUp } from "../src/predict";
import { testDb } from "./d1";

let db: DatabaseSync;
let env: Env;
beforeEach(() => {
  const t = testDb();
  db = t.db;
  env = { DB: t.DB as unknown as Env["DB"], VENUE: "jupiter" };
});

const T0 = Date.UTC(2026, 11, 18, 12, 0, 0);
const NOW = T0 + 60_000;
const L = marketsAt("SOL", 60, NOW).open; // starts T0 + 1h, ends T0 + 2h

/** 1-minute bars from 3 hours before T0 to 3 hours after: flat at 100, then from `from` the price follows `path`
 *  (minutes since `from` → price). The open of each bar is the previous close. */
function source(path: (min: number) => number = () => 100, from = L.startAt): PriceSource {
  const bars = (g: number): Candle[] => {
    const out: Candle[] = [];
    let prev = 100;
    for (let t = T0 / 1000 - 3 * 3600; t < T0 / 1000 + 3 * 3600; t += g) {
      const endMin = ((t + g) * 1000 - from) / 60_000;
      const close = endMin <= 0 ? 100 + Math.sin(t / 60) * 0.05 : path(endMin);
      out.push([t, close, prev]);
      prev = close;
    }
    return out;
  };
  return { range: async (_s, _a, _b, g) => bars(g), recent: async (_s, g) => bars(g) };
}
const none: PriceSource = { range: async () => [], recent: async () => [] };

const balance = (u: string) =>
  (db.prepare("SELECT balance FROM pm_accounts WHERE user_id = ?").get(u) as { balance: number } | undefined)?.balance;
const ledgerSum = (u: string) =>
  (db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM pm_ledger WHERE user_id = ?").get(u) as { s: number }).s;
const draw = (u: string, end: number, usd = 10) =>
  enter(env, u, { market: L.id, amount: usd * USD, shape: [{ t: 0, r: 1 }, { t: 60, r: end }] }, NOW);

describe("line markets", () => {
  it("takes a drawing and lets you redraw without paying again", async () => {
    expect(await draw("a", 1.01)).toMatchObject({ ok: true, stake: 10 * USD });
    expect(await enter(env, "a", { market: L.id, shape: [{ t: 0, r: 1 }, { t: 60, r: 0.99 }] }, NOW)).toMatchObject({
      ok: true,
      stake: 10 * USD,
    });
    expect(balance("a")).toBe(PLAY_GRANT - 10 * USD);
    expect(await enter(env, "b", { market: L.id, shape: [{ t: 0, r: 1 }, { t: 60, r: 0.99 }] }, NOW)).toMatchObject({
      ok: false,
    });
    expect(await draw("c", 1.5)).toMatchObject({ ok: false, status: 400 });
  });
  it("pays the drawings above the median and takes the stakes below it", async () => {
    // The price climbs 1% over the hour. Closest first: a, b, then c (flat), d (falls).
    await draw("a", 1.01);
    await draw("b", 1.007);
    await draw("c", 1.0);
    await draw("d", 0.99);
    const src = source((min) => 100 + Math.min(min, 60) / 60, L.startAt);
    await settleDue(env, src, L.endAt + 120_000);
    const m = db.prepare("SELECT outcome, players, median FROM pm_markets WHERE id = ?").get(L.id) as { outcome: string; median: number };
    expect(m.outcome).toBe("settled");
    expect(balance("c")).toBe(PLAY_GRANT - 10 * USD);
    expect(balance("d")).toBe(PLAY_GRANT - 10 * USD);
    expect(balance("a")! > balance("b")! && balance("b")! > PLAY_GRANT).toBe(true);
    const ranks = db.prepare("SELECT user_id, rank FROM pm_entries WHERE market_id = ? ORDER BY rank").all(L.id) as { user_id: string }[];
    expect(ranks.map((r) => r.user_id)).toEqual(["a", "b", "c", "d"]);
    const total = ["a", "b", "c", "d"].reduce((s, u) => s + balance(u)!, 0) + ledgerSum("__house__");
    expect(total).toBe(4 * PLAY_GRANT);
  });
  it("refunds with fewer than three players", async () => {
    await draw("a", 1.01);
    await draw("b", 0.99);
    await settleDue(env, source(), L.endAt + 120_000);
    expect(balance("a")).toBe(PLAY_GRANT);
    expect(balance("b")).toBe(PLAY_GRANT);
  });
});

describe("state and top-up", () => {
  it("shows one coin: candles, the market to draw, the one playing, and your entries", async () => {
    await draw("a", 1.01);
    const s = await predictState(env, "a", source(), NOW);
    expect(s).toMatchObject({ sym: "SOL", lineLen: 60 });
    expect(s.candles[60].length).toBeGreaterThan(100);
    expect(s.line.open).toMatchObject({ id: L.id, pot: 10 * USD, players: 1, mine: { amount: 10 * USD } });
    expect(s.line.running.actual?.length).toBeGreaterThan(1);
    expect(s.me?.balance).toBe(PLAY_GRANT - 10 * USD);
    expect(s.me?.history[0]).toMatchObject({ sym: "SOL", len: 60 });
  });
  it("shows the crowd's drawings and standings once a line market runs", async () => {
    await draw("a", 1.01);
    await draw("b", 0.99);
    const s = await predictState(env, "b", source(), L.startAt + 20 * 60_000);
    expect(s.line.running.id).toBe(L.id);
    expect(s.line.running.crowd).toHaveLength(1);
    expect(s.line.running.top.map((t) => t.who)).toContain("You");
  });
  it("tops up to $100 once a day", async () => {
    await draw("a", 1.01, 40);
    expect(await topUp(env, "a", NOW)).toMatchObject({ ok: false });
    expect(await topUp(env, "a", T0 + 25 * 3_600_000)).toMatchObject({ ok: true });
    expect(balance("a")).toBe(PLAY_GRANT);
    expect(ledgerSum("a")).toBe(PLAY_GRANT);
  });
});
