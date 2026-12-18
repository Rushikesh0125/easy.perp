/* Up/Down markets against a real SQLite database built from the migrations, with a fake price source. */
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
const M = marketsAt("SOL", 5, T0 + 60_000).open; // starts T0 + 5m, ends T0 + 10m

/** 1-minute candles over the market: opens at `start`, the last one closes at `end`. */
function source(start: number, end: number): PriceSource {
  const s = M.startAt / 1000;
  const candles: Candle[] = [0, 1, 2, 3, 4].map((i) => [s + i * 60, i === 4 ? end : start, start]);
  return { range: async () => candles, recent: async () => candles };
}
const none: PriceSource = { range: async () => [], recent: async () => [] };

const balance = (u: string) =>
  (db.prepare("SELECT balance FROM pm_accounts WHERE user_id = ?").get(u) as { balance: number } | undefined)?.balance;
const ledgerSum = (u: string) =>
  (db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM pm_ledger WHERE user_id = ?").get(u) as { s: number }).s;
const join = (u: string, side: string, usd: number, now = T0 + 60_000) =>
  enter(env, u, { market: M.id, side, amount: usd * USD }, now);

describe("entering", () => {
  it("opens an account with $100 of play money and charges the stake", async () => {
    expect(await join("a", "up", 30)).toMatchObject({ ok: true, stake: 30 * USD });
    expect(balance("a")).toBe(PLAY_GRANT - 30 * USD);
    expect(ledgerSum("a")).toBe(balance("a"));
  });
  it("adds to the same side but refuses the other side, without charging", async () => {
    await join("a", "up", 10);
    expect(await join("a", "up", 5)).toMatchObject({ ok: true, stake: 15 * USD });
    expect(await join("a", "down", 5)).toMatchObject({ ok: false, status: 409 });
    expect(balance("a")).toBe(PLAY_GRANT - 15 * USD);
  });
  it("refuses more than the balance, and leaves nothing behind", async () => {
    await join("a", "up", 80);
    expect(await join("a", "up", 30)).toMatchObject({ ok: false, error: expect.stringMatching(/enough/) });
    expect(balance("a")).toBe(20 * USD);
    expect(ledgerSum("a")).toBe(20 * USD);
  });
  it("refuses a market that has locked, or isn't open yet", async () => {
    expect(await join("a", "up", 5, M.lockAt)).toMatchObject({ ok: false, status: 409 });
    expect(await join("a", "up", 5, M.startAt - 10 * 60_000)).toMatchObject({ ok: false, status: 409 });
    expect(await enter(env, "a", { market: "SOL-5-1", side: "up", amount: USD })).toMatchObject({ ok: false });
  });
});

describe("settling", () => {
  const after = M.endAt + 120_000;
  it("pays the winners the pot minus 5%, once", async () => {
    await join("a", "up", 30);
    await join("b", "up", 10);
    await join("c", "down", 60);
    await settleDue(env, source(100, 101), after);
    await settleDue(env, source(100, 101), after + 1000); // again: nothing more
    expect(balance("a")).toBe(PLAY_GRANT - 30 * USD + 71.25 * USD);
    expect(balance("b")).toBe(PLAY_GRANT - 10 * USD + 23.75 * USD);
    expect(balance("c")).toBe(PLAY_GRANT - 60 * USD);
    expect(ledgerSum("__house__")).toBe(5 * USD);
    for (const u of ["a", "b", "c"]) expect(ledgerSum(u)).toBe(balance(u));
    const m = db.prepare("SELECT outcome, status, fee, players FROM pm_markets WHERE id = ?").get(M.id);
    expect(m).toMatchObject({ outcome: "up", status: "settled", fee: 5 * USD, players: 3 });
  });
  it("refunds everyone when one side is empty", async () => {
    await join("a", "up", 30);
    await settleDue(env, source(100, 101), after);
    expect(balance("a")).toBe(PLAY_GRANT);
  });
  it("waits for prices, then refunds if they never come", async () => {
    await join("a", "up", 30);
    await join("c", "down", 30);
    await settleDue(env, none, after);
    expect(balance("a")).toBe(PLAY_GRANT - 30 * USD);
    await settleDue(env, none, M.endAt + 31 * 60_000);
    expect(balance("a")).toBe(PLAY_GRANT);
    expect(balance("c")).toBe(PLAY_GRANT);
  });
  it("doesn't settle before the end", async () => {
    await join("a", "up", 30);
    await join("c", "down", 30);
    await settleDue(env, source(100, 101), M.endAt);
    expect(balance("a")).toBe(PLAY_GRANT - 30 * USD);
  });
});

describe("state and top-up", () => {
  it("shows pots, your stake and what each side pays", async () => {
    await join("a", "up", 40);
    await join("b", "down", 60);
    const s = await predictState(env, "a", none, T0 + 60_000);
    const board = s.boards.find((b) => b.sym === "SOL" && b.len === 5)!;
    expect(board.open).toMatchObject({ id: M.id, up: 40 * USD, down: 60 * USD, players: 2, mine: { side: "up", amount: 40 * USD } });
    expect(board.open.pays.up).toBeCloseTo(95 / 40);
    expect(s.me?.balance).toBe(60 * USD);
    expect(s.boards).toHaveLength(9);
  });
  it("tops up to $100 once a day", async () => {
    await join("a", "up", 40);
    expect(await topUp(env, "a", T0 + 60_000)).toMatchObject({ ok: false });
    expect(await topUp(env, "a", T0 + 25 * 3_600_000)).toMatchObject({ ok: true });
    expect(balance("a")).toBe(PLAY_GRANT);
    expect(ledgerSum("a")).toBe(PLAY_GRANT);
  });
});
