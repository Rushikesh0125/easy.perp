/* Crowd ideas, takes and the leaderboard against a real SQLite database built from the actual migrations, through a
   minimal D1-shaped adapter (as in limits.test.ts, plus all()). */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import {
  deleteIdea,
  ensureHandle,
  leaderboard,
  listIdeas,
  postIdea,
  reportIdea,
  setHandle,
  takeIdea,
} from "../src/social";

function d1(db: DatabaseSync) {
  const exec = (sql: string, args: unknown[], fn: "run" | "get" | "all") => {
    if (/\?\d/.test(sql)) {
      const named = Object.fromEntries(args.map((v, i) => [`p${i + 1}`, v]));
      return db.prepare(sql.replace(/\?(\d+)/g, ":p$1"))[fn](named as never);
    }
    return db.prepare(sql)[fn](...(args as never[]));
  };
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) {
          args = a;
          return stmt;
        },
        async run() {
          await new Promise((r) => setTimeout(r, Math.random() * 3));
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
    },
  };
}

let db: DatabaseSync;
let env: Env;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const dir = join(__dirname, "..", "migrations");
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  env = { DB: d1(db) as unknown as Env["DB"], VENUE: "jupiter", SOCIAL_HOURLY_LIMIT: "3" };
});

const A = "did:privy:alice";
const B = "did:privy:bob";
const shape = [
  { t: 0, r: 1 },
  { t: 2, r: 0.99 },
  { t: 4, r: 1.04 },
];
const post = (user = A, body: Record<string, unknown> = {}) =>
  postIdea(env, user, { sym: "SOL", dir: "up", shape, ...body }, 150);

describe("handles", () => {
  it("are created once and kept", async () => {
    const h = await ensureHandle(env, A);
    expect(h).toMatch(/^[a-z]+\d+$/);
    expect(await ensureHandle(env, A)).toBe(h);
  });
  it("don't overwrite the wallet bound by /me", async () => {
    db.prepare("INSERT INTO users (id, privy_id, wallet) VALUES (?, ?, 'W1')").run(A, A);
    await ensureHandle(env, A);
    expect((db.prepare("SELECT wallet FROM users WHERE privy_id = ?").get(A) as { wallet: string }).wallet).toBe("W1");
  });
  it("pick another variant when the handle is taken", async () => {
    const h = await ensureHandle(env, A);
    db.prepare("UPDATE users SET privy_id = 'did:privy:other', id = 'did:privy:other' WHERE privy_id = ?").run(A);
    // A new user whose hash would give the same handle: simulate by pre-taking A's handle and asking for A again.
    expect(await ensureHandle(env, A)).not.toBe(h);
  });
});

describe("posting ideas", () => {
  it("stores the server's price and lists it with the handle", async () => {
    const r = await post();
    expect(r.ok).toBe(true);
    const [i] = await listIdeas(env, A, null);
    expect(i).toMatchObject({ sym: "SOL", dir: "up", p0: 150, takes: 0, mine: true, took: false });
    expect(i!.shape).toEqual(shape);
    expect(i!.handle).toBe(await ensureHandle(env, A));
  });
  it("refuses bad input", async () => {
    expect(await post(A, { sym: "DOGE" })).toMatchObject({ ok: false, status: 400 });
    expect(await post(A, { dir: "down" })).toMatchObject({ ok: false, status: 400 });
    expect(await postIdea(env, A, { sym: "SOL", dir: "up", shape }, null)).toMatchObject({ ok: false, status: 503 });
  });
  it("never lets parallel posts exceed the hourly cap", async () => {
    const rs = await Promise.all(Array.from({ length: 8 }, () => post()));
    expect(rs.filter((r) => r.ok)).toHaveLength(3);
    expect(rs.filter((r) => !r.ok && r.status === 429)).toHaveLength(5);
    expect(await post(B)).toMatchObject({ ok: true }); // the cap is per user
  });
  it("hides ideas that ended more than 12h ago and filters by market", async () => {
    await post();
    await post(A, { sym: "ETH" });
    db.prepare("UPDATE ideas SET created_at = unixepoch() - 20 * 3600 WHERE market = 'SOL'").run(); // 4h idea, ended 16h ago
    const all = await listIdeas(env, null, null);
    expect(all.map((i) => i.sym)).toEqual(["ETH"]);
    expect(await listIdeas(env, null, "SOL")).toHaveLength(0);
  });
});

describe("taking ideas", () => {
  it("counts each user once and refuses your own idea", async () => {
    const r = await post();
    if (!r.ok) throw new Error("post failed");
    expect(await takeIdea(env, B, r.id)).toEqual({ ok: true, takes: 1 });
    expect(await takeIdea(env, B, r.id)).toEqual({ ok: true, takes: 1 });
    expect(await takeIdea(env, A, r.id)).toMatchObject({ ok: false, status: 400 });
    expect(await takeIdea(env, B, "ID-nope")).toMatchObject({ ok: false, status: 404 });
    const [i] = await listIdeas(env, B, null);
    expect(i).toMatchObject({ takes: 1, took: true, mine: false });
  });
});

describe("leaderboard", () => {
  let n = 0;
  const trade = (user: string, net: number, coll: number, ago = 0) => {
    const id = `P${++n}`;
    db.prepare("INSERT OR IGNORE INTO users (id, privy_id) VALUES (?, ?)").run(user, user);
    db.prepare(
      "INSERT INTO positions (id, user_id, market, side, entry, size_usd, collateral, state) VALUES (?, ?, 'SOL', 'long', 100, ?, ?, 'closed')",
    ).run(id, user, coll * 5, coll);
    db.prepare(
      "INSERT INTO receipts (id, position_id, exit, reason, price_result, fees, borrow, net, returned, closed_at) VALUES (?, ?, 101, 'target', ?, 0, 0, ?, ?, unixepoch() - ?)",
    ).run(`R${n}`, id, net, net, coll + net, ago);
  };

  it("ranks by return on risk, not dollars, with a minimum of 3 trades", async () => {
    // Whale: +$60 on $1000. Small: +$12 on $30. Two trades only: not ranked.
    for (const net of [20, 20, 20]) trade("did:privy:whale", net, 1000 / 3);
    for (const net of [6, -2, 8]) trade("did:privy:small", net, 10);
    for (const net of [50, 50]) trade("did:privy:few", net, 10);
    const { rows } = await leaderboard(env, 0, null);
    expect(rows.map((r) => [r.rank, r.trades, +r.ror.toFixed(3)])).toEqual([
      [1, 3, 0.4],
      [2, 3, 0.06],
    ]);
  });

  it("only counts the window and returns the viewer even when unranked", async () => {
    for (const net of [5, 5, 5]) trade(A, net, 10, 8 * 86400); // last week
    trade(A, 1, 10);
    const week = await leaderboard(env, Math.floor(Date.now() / 1000) - 86400, A);
    expect(week.rows).toHaveLength(0);
    expect(week.me).toMatchObject({ rank: null, trades: 1, wins: 1, me: true });
    const all = await leaderboard(env, 0, A);
    expect(all.me).toMatchObject({ rank: 1, trades: 4 });
  });

  it("shows a viewer with no trades", async () => {
    const { me } = await leaderboard(env, 0, B);
    expect(me).toMatchObject({ rank: null, trades: 0, me: true });
  });
});

describe("choosing a handle", () => {
  it("validates, lowercases and keeps names unique", async () => {
    expect(await setHandle(env, A, "@Wick_Hunter")).toMatchObject({ ok: true, handle: "wick_hunter" });
    expect(await setHandle(env, B, "wick_hunter")).toMatchObject({ ok: false, status: 409 });
    expect(await setHandle(env, B, "x")).toMatchObject({ ok: false, status: 400 });
    expect(await setHandle(env, B, "admin")).toMatchObject({ ok: false, status: 400 });
    expect(await ensureHandle(env, A)).toBe("wick_hunter");
  });
  it("allows one change a day", async () => {
    expect(await setHandle(env, A, "first_name")).toMatchObject({ ok: true });
    expect(await setHandle(env, A, "second_name")).toMatchObject({ ok: false, status: 429 });
    db.prepare("UPDATE users SET handle_set_at = unixepoch() - 90000 WHERE privy_id = ?").run(A);
    expect(await setHandle(env, A, "second_name")).toMatchObject({ ok: true });
  });
});

describe("moderation", () => {
  it("a report hides the idea for the reporter at once, for everyone after 3", async () => {
    const r = await post();
    if (!r.ok) throw new Error("post failed");
    expect(await reportIdea(env, A, r.id, "spam")).toMatchObject({ ok: false, status: 400 }); // own idea
    expect(await reportIdea(env, B, r.id, "spam")).toEqual({ ok: true });
    expect(await reportIdea(env, B, r.id, "spam")).toEqual({ ok: true }); // counted once
    expect(await listIdeas(env, B, null)).toHaveLength(0);
    expect(await listIdeas(env, null, null)).toHaveLength(1);
    await reportIdea(env, "did:privy:c", r.id, "abuse");
    await reportIdea(env, "did:privy:d", r.id, "nonsense"); // unknown reason → other
    expect(await listIdeas(env, null, null)).toHaveLength(0);
  });
  it("only the author can delete, and deleted ideas can't be taken", async () => {
    const r = await post();
    if (!r.ok) throw new Error("post failed");
    expect(await deleteIdea(env, B, r.id)).toMatchObject({ ok: false, status: 403 });
    expect(await deleteIdea(env, A, r.id)).toEqual({ ok: true });
    expect(await listIdeas(env, A, null)).toHaveLength(0);
    expect(await takeIdea(env, B, r.id)).toMatchObject({ ok: false, status: 404 });
    expect(await deleteIdea(env, A, "ID-nope")).toMatchObject({ ok: false, status: 404 });
  });
});

describe("leaderboard wallets", () => {
  it("rows carry the trader's wallet for Solscan", async () => {
    db.prepare("INSERT INTO users (id, privy_id, wallet) VALUES (?, ?, 'WaLLeT111')").run(A, A);
    for (const [i, net] of [5, 5, 5].entries()) {
      db.prepare(
        "INSERT INTO positions (id, user_id, market, side, entry, size_usd, collateral, state) VALUES (?, ?, 'SOL', 'long', 100, 50, 10, 'closed')",
      ).run(`W${i}`, A);
      db.prepare(
        "INSERT INTO receipts (id, position_id, exit, reason, price_result, fees, borrow, net, returned) VALUES (?, ?, 101, 'target', ?, 0, 0, ?, 15)",
      ).run(`WR${i}`, `W${i}`, net, net);
    }
    const { rows } = await leaderboard(env, 0, null);
    expect(rows[0]).toMatchObject({ wallet: "WaLLeT111", trades: 3 });
  });
});
