/* Live trading end to end on a LOCAL MAINNET FORK (Surfpool). No real funds, no vault.
 *
 * What is real: Jupiter Perps' deployed program and accounts (forked from mainnet), Jupiter's swap route for longs
 * paid in USDC, the easy.perp API (wrangler dev, pointed at the fork) with its OrderWatch watcher, sponsored network
 * fees, and the user flow (the API builds each transaction, the trader's key signs, the API relays).
 * What is simulated: Jupiter's off-chain keeper (we write the filled / closed Position and remove the request, like the
 * keeper would) and the trader's starting SOL and USDC (airdrop + cheatcode).
 *
 * Prerequisites (see onchain/README.md → "Trading on a mainnet fork"):
 *   1. tsx scripts/e2e-trade-setup.ts                        .e2e/trade.env (once)
 *   2. surfpool running on :8899 (launch config "surfpool")
 *   3. wrangler d1 migrations apply easyperp --local --persist-to .wrangler/fork
 *   4. API running on :8789 (launch config "api-fork")
 * Usage: tsx scripts/e2e-trade.ts   (each run uses a fresh trader wallet, so it can be rerun on the same fork) */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CUSTODY,
  DOVES_AG,
  DOVES_PROGRAM,
  getCustodyDecoder,
  JLP_POOL,
  PERPS_PROGRAM,
  POSITION_REQUEST_DISCRIMINATOR,
} from "@easyperp/jupiter";
import {
  type Address,
  address,
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
  type KeyPairSigner,
  lamports,
  partiallySignTransaction,
} from "@solana/kit";
import { importJWK, SignJWT } from "jose";

const HERE = dirname(fileURLToPath(import.meta.url));
const E2E = join(HERE, "..", ".e2e");
const FIXTURES = join(HERE, "..", "..", "..", "onchain", "fixtures");
const RPC_URL = process.env.E2E_RPC ?? "http://127.0.0.1:8899";
const API = process.env.E2E_API ?? "http://127.0.0.1:8789/api";
const USDC_MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const rpc = createSolanaRpc(RPC_URL);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------- reporting ---------- */
let passed = 0;
let total = 0;
function check(step: string, ok: boolean, detail = "") {
  total++;
  if (ok) passed++;
  console.log(`${ok ? "  ✓" : "  ✗"} ${step}${detail ? ` — ${detail}` : ""}`);
  if (!ok) {
    console.log(`\n${passed}/${total} checks passed (stopped at the first failure)`);
    process.exit(1);
  }
}
const sol = (l: bigint | number) => `${(Number(l) / 1e9).toFixed(6)} SOL`;

/* ---------- fork helpers ---------- */
async function cheat(method: string, params: unknown[]) {
  const r = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await r.json()) as { result?: unknown; error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
async function chainNow() {
  const a = await rpc.getAccountInfo(address("SysvarC1ock11111111111111111111111111111111"), { encoding: "base64" }).send();
  return Number(Buffer.from(a.value!.data[0], "base64").readBigInt64LE(32));
}
async function raw(addr: Address) {
  const a = await rpc.getAccountInfo(addr, { encoding: "base64" }).send();
  return a.value ? { data: Buffer.from(a.value.data[0], "base64"), lamports: a.value.lamports } : null;
}
async function setAccount(addr: Address, data: Buffer, owner: Address, lamportsN: number) {
  await cheat("surfnet_setAccount", [addr, { lamports: lamportsN, data: data.toString("hex"), owner }]);
}
async function removeAccount(addr: Address) {
  await cheat("surfnet_setAccount", [addr, { lamports: 0, data: "", owner: "11111111111111111111111111111111" }]);
}
/** Jupiter refuses exit / target requests when its price feed is more than 5s old, and nothing updates the feed on
 *  a fork. Like the fork keeper, keep each feed's publish time on the fork clock (the price stays as forked). */
let feeds: Address[] = [];
async function freshFeeds() {
  if (!feeds.length)
    for (const sym of ["SOL", "ETH", "BTC", "USDC"] as const)
      feeds.push(getCustodyDecoder().decode((await raw(CUSTODY[sym]))!.data).dovesAgOracle);
  const now = BigInt(await chainNow());
  for (const f of feeds) {
    const a = await raw(f);
    if (!a || a.data.length !== DOVES_AG.size) continue;
    a.data.writeBigInt64LE(now, DOVES_AG.timestampOffset);
    await setAccount(f, a.data, DOVES_PROGRAM, Number(a.lamports));
  }
}
const solBalance = async (a: Address) => (await rpc.getBalance(a).send()).value;
async function confirm(sig: string) {
  for (let i = 0; i < 60; i++) {
    const st = (await rpc.getSignatureStatuses([sig as never]).send()).value[0];
    if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return;
    await sleep(250);
  }
  throw new Error(`not confirmed: ${sig}`);
}
function addressBytes(a: Address) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of a) n = n * 58n + BigInt(A.indexOf(ch));
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

/* ---------- API helpers ---------- */
let token = "";
async function call(path: string, body?: unknown) {
  const r = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as any };
}
async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const r = await call(path, body);
  if (r.status >= 300) throw new Error(`${path} ${r.status}: ${r.body.error}${r.body.logs ? `\n${r.body.logs.join("\n")}` : ""}`);
  return r.body;
}
async function signWire(b64: string, signer: KeyPairSigner) {
  const tx = getTransactionDecoder().decode(new Uint8Array(getBase64Encoder().encode(b64)));
  return getBase64EncodedWireTransaction(await partiallySignTransaction([signer.keyPair], tx));
}
async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, ms = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await f().catch(() => null);
    if (v) return v;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for: ${what}`);
}
/** The Jupiter PositionRequest a landed transaction created (found among its writable accounts). */
async function requestOf(sig: string) {
  const tx = await until("transaction details", async () =>
    rpc.getTransaction(sig as never, { maxSupportedTransactionVersion: 0, encoding: "json" }).send(),
  );
  const keys = tx.transaction.message.accountKeys as Address[];
  for (const k of keys) {
    const a = await raw(k);
    if (a && a.data.length > 8 && a.data.subarray(0, 8).equals(Buffer.from(POSITION_REQUEST_DISCRIMINATOR))) return { request: k, feePayer: keys[0]! };
  }
  return { request: null, feePayer: keys[0]! };
}

/* ---------- Jupiter keeper simulation ---------- */
type Sym = "SOL" | "ETH" | "BTC";
/** Write the Position the keeper would create on fill (real 216-byte layout from a mainnet fixture). */
async function keeperFill(p: { owner: Address; sym: Sym; long: boolean; sizeUsd: number; collUsd: number; price: number }) {
  const now = await chainNow();
  const coll = p.long ? CUSTODY[p.sym] : CUSTODY.USDC;
  const d = Buffer.from(readFileSync(join(FIXTURES, "position_short_1.bin")));
  const put = (o: number, a: Address) => Buffer.from(addressBytes(a)).copy(d, o);
  put(8, p.owner);
  put(72, CUSTODY[p.sym]);
  put(104, coll);
  d.writeBigInt64LE(BigInt(now), 136); // openTime
  d.writeBigInt64LE(BigInt(now), 144); // updateTime
  d.writeUInt8(p.long ? 1 : 2, 152);
  d.writeBigUInt64LE(BigInt(Math.round(p.price * 1e6)), 153);
  d.writeBigUInt64LE(BigInt(Math.round(p.sizeUsd * 1e6)), 161);
  d.writeBigUInt64LE(BigInt(Math.round(p.collUsd * 1e6)), 169);
  d.writeBigInt64LE(0n, 177); // realisedPnlUsd
  const [pda, bump] = await getProgramDerivedAddress({
    programAddress: PERPS_PROGRAM,
    seeds: [
      new TextEncoder().encode("position"),
      addressBytes(p.owner),
      addressBytes(JLP_POOL),
      addressBytes(CUSTODY[p.sym]),
      addressBytes(coll),
      Uint8Array.of(p.long ? 1 : 2),
    ],
  });
  d.writeUInt8(bump, 209);
  await setAccount(pda, d, PERPS_PROGRAM, 2_394_240);
  return pda;
}
/** The keeper executed the close: size 0, realised PnL recorded. */
async function keeperClose(position: Address, realisedUsd: number) {
  const a = (await raw(position))!;
  a.data.writeBigUInt64LE(0n, 161);
  a.data.writeBigInt64LE(BigInt(Math.round(realisedUsd * 1e6)), 177);
  a.data.writeBigInt64LE(BigInt(await chainNow()), 144);
  await setAccount(position, a.data, PERPS_PROGRAM, Number(a.lamports));
}

/* ================= run ================= */
console.log("\n1. Fork and wallets");
const trader = await createKeyPairSignerFromPrivateKeyBytes(crypto.getRandomValues(new Uint8Array(32)));
const feePayer = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(join(E2E, "crank.json"), "utf8"))));
await confirm(await rpc.requestAirdrop(feePayer.address, lamports(2_000_000_000n)).send());
// The trader gets 0.05 SOL: the amount the plan budgets for a real test wallet. Fees are sponsored; this covers rent.
await confirm(await rpc.requestAirdrop(trader.address, lamports(50_000_000n)).send());
await cheat("surfnet_setTokenAccount", [trader.address, USDC_MINT, { amount: 100_000_000 }]);
check("fork is up, trader holds 0.05 SOL and $100 USDC", (await solBalance(trader.address)) === 50_000_000n, `trader ${trader.address.slice(0, 6)}…`);
await freshFeeds();
setInterval(() => freshFeeds().catch((e) => console.error("feed refresh failed", e)), 2000).unref();

console.log("\n2. Sign in to the API");
const { jwk } = JSON.parse(readFileSync(join(E2E, "auth.json"), "utf8"));
token = await new SignJWT({ sid: "e2e" })
  .setProtectedHeader({ alg: "ES256" })
  .setIssuer("privy.io")
  .setAudience("e2e_app")
  .setSubject(`did:privy:fork-${trader.address.slice(0, 10)}`)
  .setIssuedAt()
  .setExpirationTime("1h")
  .sign(await importJWK(jwk, "ES256"));
const health = await api("/health");
check("API is up with sponsored fees", health.ok && health.sponsor);
const vault = await api("/vault");
check("vault is off (trading only)", !vault.enabled);
await api("/me", { wallet: trader.address });
const { prices } = await api<{ prices: Record<Sym, number> }>("/prices");
check("live prices", prices.SOL > 0 && prices.ETH > 0, `SOL $${prices.SOL.toFixed(2)}, ETH $${prices.ETH.toFixed(2)}`);

console.log("\n3. Order checks");
const idem = (tag: string) => `EP-${tag}${Date.now().toString(36).toUpperCase().slice(-6)}`;
const P = prices.SOL;
const longOrder = { sym: "SOL", dir: "up", collUsd: 20, sizeUsd: 100, stop: P * 0.97, target: P * 1.05 };
check("refuses a stop on the wrong side", (await call("/orders", { ...longOrder, idemKey: idem("BAD"), stop: P * 1.02 })).status === 422);
check("refuses collateral under $10", (await call("/orders", { ...longOrder, idemKey: idem("BAD"), collUsd: 5, sizeUsd: 25 })).status === 422);

console.log("\n4. Open a SOL long ($20 × 5, paid in USDC)");
const prep = await api("/orders", { ...longOrder, idemKey: idem("L") });
check("API prepared the open", !!prep.transaction, prep.order.id);
const bytes = new Uint8Array(getBase64Encoder().encode(await signWire(prep.transaction, trader)));
bytes[bytes.length - 1]! ^= 1;
check("refuses a tampered transaction", (await call(`/orders/${prep.order.id}/submit`, { transaction: getBase64Decoder().decode(bytes) })).status === 409);
check("refuses an unsigned transaction", (await call(`/orders/${prep.order.id}/submit`, { transaction: prep.transaction })).status === 422);
const solBefore = await solBalance(trader.address);
const sub = await api(`/orders/${prep.order.id}/submit`, { transaction: await signWire(prep.transaction, trader) });
check("relayed the signed open", !!sub.order.txSig);
const { request, feePayer: paidBy } = await requestOf(sub.order.txSig);
check("Jupiter's real program accepted the request on the fork", !!request, request ?? "no PositionRequest found");
check("network fee paid by the sponsor, not the trader", paidBy === feePayer.address);
const rentHeld = solBefore - (await solBalance(trader.address));
check("trader's SOL only went to refundable rent", rentHeld > 0n && rentHeld < 20_000_000n, `${sol(rentHeld)} held as rent`);
await until("order waiting for the keeper", async () => (await api(`/orders/${prep.order.id}`)).order.state === "waiting");
check("watcher sees the request waiting for the keeper", true);

console.log("\n5. Keeper fills → position");
const posPda = await keeperFill({ owner: trader.address, sym: "SOL", long: true, sizeUsd: 100, collUsd: 20, price: P });
await removeAccount(request!);
const filled = await until("order filled", async () => {
  const o = await api(`/orders/${prep.order.id}`);
  return o.order.state === "filled" && o.positionId;
});
const pos = await until("position listed", async () => (await api("/positions")).positions.find((p: any) => p.id === filled));
check("position is open at the fill price", pos.state === "open" && Math.abs(pos.entry - P) < 0.01, `entry $${pos.entry.toFixed(2)}, size $${pos.sizeUsd}`);
check("app asks to set the exit and target", pos.needs === "protect" && !pos.protected);

console.log("\n6. Set exit and target (two Jupiter trigger requests)");
const prot = await api(`/positions/${pos.id}/protect`, {});
const protSig = (await api(`/positions/${pos.id}/submit`, { transaction: await signWire(prot.transaction, trader) })).signature;
await confirm(protSig);
const protPos = (await api("/positions")).positions.find((p: any) => p.id === pos.id);
check("exit and target are on chain", protPos.protected && !protPos.needs, protSig.slice(0, 12));

console.log("\n7. Close, but the keeper refuses it (price moved past the limit)");
const c1 = await api(`/positions/${pos.id}/close`, {});
check("first close accepts 2% from the price", c1.slippage === 0.02);
const c1sig = (await api(`/positions/${pos.id}/submit`, { transaction: await signWire(c1.transaction, trader) })).signature;
const { request: closeReq } = await requestOf(c1sig);
check("close request created", !!closeReq);
await removeAccount(closeReq!); // the keeper rejected it; the position stays open
const reopened = await until(
  "watcher puts the position back to open",
  async () => (await api("/positions")).positions.find((p: any) => p.id === pos.id && p.state === "open" && p.needs === "close"),
  60_000,
);
check("position back to open, user told to close again", !!reopened.closeError, reopened.closeError?.slice(0, 60));
check("next close widens to 4%", reopened.nextExitSlippage === 0.04);

console.log("\n8. Close again → keeper closes → receipt");
const c2 = await api(`/positions/${pos.id}/close`, {});
check("retry accepts 4%", c2.slippage === 0.04);
const c2sig = (await api(`/positions/${pos.id}/submit`, { transaction: await signWire(c2.transaction, trader) })).signature;
const { request: closeReq2 } = await requestOf(c2sig);
const net = -0.15; // open + close fee on $100 plus a little borrow
await keeperClose(posPda, net);
await removeAccount(closeReq2!);
const rcp = await until("receipt", async () => (await api("/positions")).receipts.find((r: any) => r.positionId === pos.id));
check("receipt written with Jupiter's realised result", Math.abs(rcp.net - net) < 1e-6 && rcp.reason === "manual", `net $${rcp.net}, fees $${rcp.fees.toFixed(4)}`);
check("position no longer listed as open", !(await api("/positions")).positions.some((p: any) => p.id === pos.id));

console.log("\n9. ETH short that the keeper never fills");
const E = prices.ETH;
const prepS = await api("/orders", { idemKey: idem("S"), sym: "ETH", dir: "down", collUsd: 15, sizeUsd: 45, stop: E * 1.03, target: E * 0.95 });
const subS = await api(`/orders/${prepS.order.id}/submit`, { transaction: await signWire(prepS.transaction, trader) });
const { request: reqS } = await requestOf(subS.order.txSig);
await removeAccount(reqS!); // refused, and no position appears
const failed = await until("order marked failed", async () => {
  const o = (await api(`/orders/${prepS.order.id}`)).order;
  return o.state === "failed" && o;
});
check("order fails with a clear message, nothing opened", !!failed.error, failed.error);

const spent = 50_000_000n - (await solBalance(trader.address));
console.log(`\nTrader SOL used over the whole run: ${sol(spent)} (rent; on mainnet the keeper returns it when requests close)`);
console.log(`\n${passed}/${total} checks passed`);
process.exit(passed === total ? 0 : 1);
