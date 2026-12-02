/* Daily Chart against a real SQLite database built from the migrations, with a fake candle source. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Candle } from "@easyperp/core";
import { beforeEach, describe, expect, it } from "vitest";
import { type CandleSource, dailyState, enterDaily, settleDaily } from "../src/daily";
import type { Env } from "../src/env";

function d1(db: DatabaseSync) {
  const exec = (sql: string, args: unknown[], fn: "run" | "get" | "all") => {
    if (/\?\d/.test(sql)) {
      const named = Object.fromEntries(args.map((v, i) => [`p${i + 1}`, v]));
      return db.prepare(sql.replace(/\?(\d+)/g, ":p$1"))[fn](named as never);
    }
    return db.prepare(sql)[fn](...(args as never[]));
  };
  const make = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind(...a: unknown[]) {
        args = a;
        return stmt;
      },
      async run() {
        const r = exec(sql, args, "run") as { changes: number | bigint };
        return { meta: { changes: Number(r.changes) } };
      },
      async first<T>() {
        return (exec(sql, args, "get") as T) ?? null;
      },
      async all<T>() {
        return { results: exec(sql, args, "all") as T[] };
      },
    };
    return stmt;
  };
  return {
    prepare: make,
    async batch(stmts: { run: () => Promise<unknown> }[]) {
      db.exec("BEGIN");
      try {
        for (const s of stmts) await s.run();
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return [];
    },
  };
}

let db: DatabaseSync;
let env: Env;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const dir = join(__dirname, "..", "migrations");
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  env = { DB: d1(db) as unknown as Env["DB"], VENUE: "jupiter" };
});

const DAY = "2026-12-02";
const lock = Date.parse(`${DAY}T12:00:00Z`);
const before = lock - 3 * 3_600_000; // 09:00, open for today
const after = lock + 5 * 3_600_000; // 17:00, ready to settle
// SOL rises steadily 2% over the window from $100.
const rs = Array.from({ length: 16 }, (_x, i) => 1 + (0.02 * (i + 1)) / 16);
const window: Candle[] = rs.map((r, i) => [lock / 1000 + i * 900, 100 * r, i === 0 ? 100 : 100 * rs[i - 1]!]);
let calls = 0;
const src: CandleSource = {
  range: async () => {
    calls++;
    return window;
  },
  recent: async () => window,
};
const up = [
  { t: 0, r: 1 },
  { t: 4, r: 1.02 },
];
const down = [
  { t: 0, r: 1 },
  { t: 4, r: 0.98 },
];

describe("daily chart", () => {
  it("saves and redraws an entry for the open contest", async () => {
    expect(await enterDaily(env, "did:privy:a", down, before)).toMatchObject({ ok: true, day: DAY });
    expect(await enterDaily(env, "did:privy:a", up, before)).toMatchObject({ ok: true });
    const s = await dailyState(env, "did:privy:a", src, before);
    expect(s.open).toMatchObject({ day: DAY, players: 1, mine: up });
    expect(await enterDaily(env, "did:privy:a", [{ t: 0, r: 1 }], before)).toMatchObject({ ok: false, status: 400 });
  });

  it("after the lock, new drawings go to tomorrow", async () => {
    expect(await enterDaily(env, "did:privy:a", up, lock + 60_000)).toMatchObject({ day: "2026-12-03" });
  });

  it("settles once after the window and ranks by accuracy", async () => {
    await enterDaily(env, "did:privy:a", up, before);
    await enterDaily(env, "did:privy:b", down, before);
    calls = 0;
    const s = await dailyState(env, "did:privy:b", src, after);
    expect(s.latest).toMatchObject({ day: DAY, phase: "settled", players: 2, lockPrice: 100 });
    expect(s.latest.top.map((t) => [t.rank, t.me])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(s.latest.top[0]!.accuracy).toBe(100);
    expect(s.latest.me).toMatchObject({ rank: 2, shape: down });
    await dailyState(env, null, src, after);
    expect(calls).toBe(1); // settled once
  });

  it("doesn't settle without enough candles", async () => {
    await enterDaily(env, "did:privy:a", up, before);
    const thin: CandleSource = { range: async () => window.slice(0, 6), recent: async () => window.slice(0, 6) };
    expect(await settleDaily(env, DAY, thin)).toBe(false);
    const s = await dailyState(env, "did:privy:a", thin, after);
    expect(s.latest.phase).toBe("scoring");
  });

  it("while live, shows the real path so far and your provisional accuracy", async () => {
    await enterDaily(env, "did:privy:a", up, before);
    const s = await dailyState(env, "did:privy:a", src, lock + 2 * 3_600_000 + 60_000);
    expect(s.latest.phase).toBe("live");
    expect(s.latest.actual!.length).toBe(9); // lock + 8 closes up to 14:00
    expect(s.latest.me!.accuracy).toBe(100);
    expect(s.latest.top).toEqual([]);
  });
});
