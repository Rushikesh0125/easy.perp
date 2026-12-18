/* A D1 stand-in over node:sqlite, with every migration applied, for tests that need a real database. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function d1(db: DatabaseSync) {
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

/** A fresh in-memory database with the migrations applied, and its D1 stand-in. */
export function testDb() {
  const db = new DatabaseSync(":memory:");
  const dir = join(__dirname, "..", "migrations");
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  return { db, DB: d1(db) };
}
