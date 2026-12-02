/* Outside wallets: linked by an Ed25519-signed message, refused while anything is open, and reversible. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { walletLinkMessage } from "@easyperp/core";
import { getBase58Decoder, getBase64Decoder } from "@solana/kit";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { linkWallet, unlinkWallet } from "../src/walletLink";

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
          exec(sql, args, "run");
          return { meta: {} };
        },
        async first<T>() {
          return (exec(sql, args, "get") as T) ?? null;
        },
      };
      return stmt;
    },
  };
}

async function keypair() {
  const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
  const address = getBase58Decoder().decode(raw);
  const sign = async (msg: string) =>
    getBase64Decoder().decode(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, k.privateKey, new TextEncoder().encode(msg))));
  return { address, sign };
}

const U = "did:privy:u1";
const EMB = "5BZWY6XWPxuWFxs2jagkmUkCoBWmJ6c4YEArr83hYBWk";
let db: DatabaseSync;
let env: Env;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const dir = join(__dirname, "..", "migrations");
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  db.prepare("INSERT INTO users (id, privy_id, wallet, embedded_wallet) VALUES (?, ?, ?, ?)").run(U, U, EMB, EMB);
  env = { DB: d1(db) as unknown as Env["DB"], VENUE: "jupiter", EXTERNAL_WALLETS: "1" } as Env;
});
const user = () => db.prepare("SELECT wallet, embedded_wallet, wallet_kind FROM users WHERE privy_id = ?").get(U);

describe("outside wallets", () => {
  it("links with a valid signature and switches back", async () => {
    const w = await keypair();
    const now = Date.now();
    const r = await linkWallet(env, U, { wallet: w.address, issuedAt: now, signature: await w.sign(walletLinkMessage(U, w.address, now)) });
    expect(r).toMatchObject({ ok: true, kind: "external" });
    expect(user()).toMatchObject({ wallet: w.address, embedded_wallet: EMB, wallet_kind: "external" });
    expect(await unlinkWallet(env, U)).toMatchObject({ ok: true, wallet: EMB });
    expect(user()).toMatchObject({ wallet: EMB, wallet_kind: "embedded" });
  });

  it("refuses wrong signers, other accounts' messages, stale signatures, and the flag off", async () => {
    const w = await keypair();
    const other = await keypair();
    const now = Date.now();
    const msg = walletLinkMessage(U, w.address, now);
    expect(await linkWallet(env, U, { wallet: w.address, issuedAt: now, signature: await other.sign(msg) })).toMatchObject({ status: 403 });
    const forOther = await w.sign(walletLinkMessage("did:privy:someone", w.address, now));
    expect(await linkWallet(env, U, { wallet: w.address, issuedAt: now, signature: forOther })).toMatchObject({ status: 403 });
    const old = now - 11 * 60_000;
    expect(
      await linkWallet(env, U, { wallet: w.address, issuedAt: old, signature: await w.sign(walletLinkMessage(U, w.address, old)) }),
    ).toMatchObject({ status: 400 });
    const off = { ...env, EXTERNAL_WALLETS: undefined } as Env;
    expect(await linkWallet(off, U, { wallet: w.address, issuedAt: now, signature: await w.sign(msg) })).toMatchObject({ status: 404 });
    expect(user()).toMatchObject({ wallet: EMB });
  });

  it("refuses switching with an open position, or a wallet another account uses", async () => {
    const w = await keypair();
    const now = Date.now();
    const sig = await w.sign(walletLinkMessage(U, w.address, now));
    db.prepare(
      "INSERT INTO positions (id, user_id, market, side, entry, size_usd, collateral, state) VALUES ('p1', ?, 'SOL', 'long', 150, 100, 10, 'open')",
    ).run(U);
    expect(await linkWallet(env, U, { wallet: w.address, issuedAt: now, signature: sig })).toMatchObject({ status: 409 });
    db.prepare("UPDATE positions SET state = 'closed'").run();
    db.prepare("INSERT INTO users (id, privy_id, wallet) VALUES ('b', 'b', ?)").run(w.address);
    expect(await linkWallet(env, U, { wallet: w.address, issuedAt: now, signature: sig })).toMatchObject({
      status: 409,
      error: expect.stringMatching(/another account/),
    });
  });
});
