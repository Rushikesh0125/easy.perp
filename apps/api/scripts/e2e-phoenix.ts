/* Local end-to-end check of the Phoenix routes (/api/phoenix/*) against a running test Worker, on mainnet data.
   Signs in as a throwaway e2e user bound to an existing Phoenix trader's address, asks the API to build every
   transaction, and SIMULATES each one (signature checks off). Nothing is signed, submitted or sent.
   The Worker must run with PRIVY_APP_ID=e2e_app, INSECURE_SKIP_WALLET_CHECK=e2e and no FEE_PAYER_KEY.
   Usage: tsx scripts/e2e-phoenix.ts <port> <auth.json> [traderAuthority] */
import { readFileSync } from "node:fs";
import { createSolanaRpc } from "@solana/kit";
import { importJWK, SignJWT } from "jose";

const port = process.argv[2] ?? "8791";
const { jwk } = JSON.parse(readFileSync(process.argv[3] ?? ".e2e/auth.json", "utf8"));
const TRADER = process.argv[4] ?? "D4oyhJpW2FiGazJf1VcFmDGpB7U4XS5LFmoCuoZDyevJ";
const RPC = /^RPC_URL=(.+)$/m.exec(readFileSync(".dev.vars", "utf8"))?.[1]?.trim();
if (!RPC) throw new Error("RPC_URL missing in .dev.vars");
const rpc = createSolanaRpc(RPC);
const base = `http://127.0.0.1:${port}/api`;
const key = await importJWK(jwk, "ES256");
const tokenFor = (sub: string) =>
  new SignJWT({ sid: "e2e" })
    .setProtectedHeader({ alg: "ES256" })
    .setIssuer("privy.io")
    .setAudience("e2e_app")
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(key);
const call = async (path: string, token: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: (await r.json()) as any };
};
let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` → ${JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 900)}`}`);
};
async function simulate(name: string, tx: string) {
  const { value } = await rpc
    .simulateTransaction(tx as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true })
    .send();
  check(`${name} simulates (CU ${value.unitsConsumed})`, value.err === null, {
    err: value.err,
    logs: value.logs?.filter((l) => /log:|failed/.test(l)).slice(-6),
  });
}

const run = Date.now();
// One e2e user per trader wallet (a wallet can belong to one account).
const T = await tokenFor(`did:privy:phx-${TRADER.slice(0, 12)}`);
const me = await call("/me", T, { wallet: TRADER });
check("bind e2e user to the trader wallet", me.status === 200, me);

const acct = await call("/phoenix/account", T);
check("account reads", acct.status === 200 && acct.body.account?.registered === true, acct.body);
const a = acct.body.account;
const markets: { sym: string; mark: number }[] = acct.body.markets ?? [];
const mark = (s: string) => markets.find((m) => m.sym === s)!.mark;
console.log(`      collateral ${a?.collateral?.toFixed(2)} free ${a?.withdrawable?.toFixed(2)} positions ${a?.positions?.map((p: any) => `${p.dir} ${p.sym}`).join(", ")}`);

// Open where the trader has no position (one trade per market on Phoenix).
const free = ["SOL", "ETH", "BTC"].find((s) => !a.positions.some((p: any) => p.sym === s) && !a.orders.some((o: any) => o.sym === s));
const held = a.positions.find((p: any) => ["SOL", "ETH", "BTC"].includes(p.sym));
if (free) {
  const px = mark(free);
  const now = await call("/phoenix/orders", T, {
    idemKey: `EP-N${String(run).slice(-6)}`, sym: free, dir: "up", collUsd: 10, sizeUsd: 50, stop: px * 0.96, target: px * 1.06,
  });
  check(`open ${free} now builds`, now.status === 200 && !!now.body.transaction, now.body);
  if (now.body.transaction) await simulate(`open ${free} now`, now.body.transaction);
  const dip = await call("/phoenix/orders", T, {
    idemKey: `EP-D${String(run).slice(-6)}`, sym: free, dir: "up", collUsd: 10, sizeUsd: 50, entryMode: "dip",
    entry: px * 0.97, waitSec: 3600, stop: px * 0.93, target: px * 1.04,
  });
  check(`dip ${free} builds`, dip.status === 200 && !!dip.body.transaction, dip.body);
  if (dip.body.transaction) await simulate(`dip ${free}`, dip.body.transaction);
  const extra = await call("/phoenix/orders", T, {
    idemKey: `EP-X${String(run).slice(-6)}`, sym: free, dir: "up", collUsd: 10, sizeUsd: 50, stop: px * 0.96, target: px * 1.06,
    targets: [px * 1.03],
  });
  check("extra targets are refused", extra.status === 422, extra.body);
  const lev = await call("/phoenix/orders", T, {
    idemKey: `EP-L${String(run).slice(-6)}`, sym: free, dir: "up", collUsd: 10, sizeUsd: 500, stop: px * 0.99, target: px * 1.06,
  });
  check("leverage over the market max is refused", lev.status === 422 && /×/.test(lev.body.error), lev.body);
}
if (held) {
  const dup = await call("/phoenix/orders", T, {
    idemKey: `EP-U${String(run).slice(-6)}`, sym: held.sym, dir: held.dir, collUsd: 10, sizeUsd: 50,
    stop: mark(held.sym) * (held.dir === "up" ? 0.96 : 1.04), target: mark(held.sym) * (held.dir === "up" ? 1.06 : 0.94),
  });
  check(`second trade on ${held.sym} is refused`, dup.status === 409, dup.body);
  const close = await call(`/phoenix/positions/${held.sym}/close`, T, {});
  check(`close ${held.sym} builds`, close.status === 200 && !!close.body.transaction, close.body);
  if (close.body.transaction) await simulate(`close ${held.sym}`, close.body.transaction);
}
const cancel = await call("/phoenix/orders/SOL/cancel", T, {});
check("cancel builds", cancel.status === 200, cancel.body);
if (cancel.body.transaction) await simulate("cancel SOL", cancel.body.transaction);
const wd = await call("/phoenix/withdraw", T, { usd: 1 });
check("withdraw builds", wd.status === 200, wd.body);
if (wd.body.transaction) await simulate("withdraw $1", wd.body.transaction);

// A wrong transaction is refused by the hash check (nothing is sent).
const bogus = await call(`/phoenix/tx/${wd.body.id}/submit`, T, { transaction: cancel.body.transaction });
check("submit refuses a transaction we didn't prepare for this id", bogus.status === 409, bogus.body);

// A brand-new wallet: sign-up builds (the wallet pays); simulate needs SOL, so only the build is checked.
const T2 = await tokenFor(`did:privy:phx-new-${run}`);
const fresh = (await import("@solana/kit")).generateKeyPairSigner;
const w2 = (await fresh()).address;
await call("/me", T2, { wallet: w2 });
const acct2 = await call("/phoenix/account", T2);
check("fresh wallet shows unregistered", acct2.status === 200 && acct2.body.account.registered === false, acct2.body);
const reg = await call("/phoenix/register", T2, {});
check("sign-up builds for a fresh wallet", reg.status === 200 && reg.body.ready === false && !!reg.body.transaction, reg.body);
const blocked = await call("/phoenix/orders", T2, {
  idemKey: `EP-F${String(run).slice(-6)}`, sym: "SOL", dir: "up", collUsd: 10, sizeUsd: 50, stop: mark("SOL") * 0.96, target: mark("SOL") * 1.06,
});
check("trading before sign-up asks for setup", blocked.status === 409 && blocked.body.needsSetup === true, blocked.body);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
