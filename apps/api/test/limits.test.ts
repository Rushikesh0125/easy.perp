/* Sponsorship budget against a real SQLite database built from the actual migrations, through a minimal D1-shaped
   adapter. Each statement runs atomically, as in D1. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { confirmSponsorSlot, releaseSponsorSlot, reserveSponsorSlot } from "../src/limits";

function d1(db: DatabaseSync) {
  // D1 accepts numbered placeholders (?1, ?2) with positional bind(); node:sqlite doesn't, so map them to :p1, :p2.
  const exec = (sql: string, args: unknown[], fn: "run" | "get") => {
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
          // Run on a later tick so Promise.all really interleaves callers, as concurrent requests would.
          await new Promise((r) => setTimeout(r, Math.random() * 3));
          const r = exec(sql, args, "run") as { changes: number | bigint };
          return { meta: { changes: Number(r.changes) } };
        },
        async first<T>() {
          await new Promise((r) => setTimeout(r, Math.random() * 3));
          return (exec(sql, args, "get") as T) ?? null;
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
  env = { DB: d1(db) as unknown as Env["DB"], VENUE: "jupiter", SPONSOR_HOURLY_LIMIT: "3", SPONSOR_DAILY_LIMIT: "5" };
});
const count = (where = "1=1") => (db.prepare(`SELECT COUNT(*) AS n FROM sponsored WHERE ${where}`).get() as { n: number }).n;

describe("sponsorship budget", () => {
  it("never lets concurrent requests from one user exceed the hourly cap", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => reserveSponsorSlot(env, "did:privy:a")));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.filter((r) => !r.ok && r.reason === "user")).toHaveLength(9);
    expect(count()).toBe(3);
  });

  it("caps the whole app per day across many accounts", async () => {
    const users = Array.from({ length: 8 }, (_, i) => `did:privy:u${i}`);
    const results = await Promise.all(users.map((u) => reserveSponsorSlot(env, u)));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    expect(results.filter((r) => !r.ok && r.reason === "global")).toHaveLength(3);
  });

  it("only counts the last hour per user and the last day globally", async () => {
    db.prepare("INSERT INTO sponsored (sig, user_id, created_at) VALUES ('old1','did:privy:a', unixepoch() - 7200)").run();
    db.prepare("INSERT INTO sponsored (sig, user_id, created_at) VALUES ('old2','did:privy:a', unixepoch() - 90000)").run();
    const r = await Promise.all([1, 2, 3, 4].map(() => reserveSponsorSlot(env, "did:privy:a")));
    expect(r.filter((x) => x.ok)).toHaveLength(3);
  });

  it("gives a slot back when nothing was sent, and records the signature when it was", async () => {
    const a = await reserveSponsorSlot(env, "did:privy:a");
    const b = await reserveSponsorSlot(env, "did:privy:a");
    if (!a.ok || !b.ok) throw new Error("expected slots");
    await releaseSponsorSlot(env, a.slot);
    await confirmSponsorSlot(env, b.slot, "5igSig");
    expect(count()).toBe(1);
    expect(count("sig = '5igSig'")).toBe(1);
    expect(count("sig LIKE 'pending:%'")).toBe(0);
    // the released slot is usable again
    const more = await Promise.all([1, 2, 3].map(() => reserveSponsorSlot(env, "did:privy:a")));
    expect(more.filter((x) => x.ok)).toHaveLength(2);
  });
});

describe("one wallet per account", () => {
  it("refuses binding the same wallet to two users", () => {
    db.prepare("INSERT INTO users (id, privy_id, wallet) VALUES ('a','a','W1')").run();
    expect(() => db.prepare("INSERT INTO users (id, privy_id, wallet) VALUES ('b','b','W1')").run()).toThrow(/UNIQUE/);
    // users without a wallet yet are fine
    db.prepare("INSERT INTO users (id, privy_id) VALUES ('c','c')").run();
    db.prepare("INSERT INTO users (id, privy_id) VALUES ('d','d')").run();
  });
});
