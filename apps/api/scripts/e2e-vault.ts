/* Funding vault end to end on a LOCAL MAINNET FORK (Surfpool). No real funds.
 *
 * What is real: Jupiter Perps' deployed program and accounts (forked from mainnet), our vault program (deployed to
 * the fork), the easy.perp API (wrangler dev, VAULT_ENABLED=1, pointed at the fork) with its OrderWatch crank, and
 * the user flow (the API builds each transaction, the trader's key signs, the API relays).
 * What is simulated (Surfpool cheatcodes): Jupiter's off-chain keeper (we write the filled / closed Position and
 * remove the request, like the keeper would), interest accrual on the custody, the passing of time, and USDC balances.
 *
 * Prerequisites (see onchain/README.md → "End to end on a mainnet fork"):
 *   1. tsx scripts/e2e-vault-setup.ts                       keys + .e2e/e2e.env
 *   2. surfpool running on :8899 (launch config "surfpool")
 *   3. vault deployed: solana program deploy ... --url http://127.0.0.1:8899
 *   4. wrangler d1 migrations apply easyperp --local --persist-to .wrangler/e2e
 *   5. API running on :8788 (launch config "api-e2e")
 * Usage: tsx scripts/e2e-vault.ts */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CUSTODY, JLP_POOL, loadVenue, PERPS_PROGRAM, positionAddress } from "@easyperp/jupiter";
import {
  type Address,
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getBase64Encoder,
  getTransactionDecoder,
  type Instruction,
  type KeyPairSigner,
  lamports,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import {
  completeWithdrawIx,
  coverageAddress,
  depositIx,
  fetchMaybeFeeReceipt,
  fetchMaybeJupCoverage,
  fetchMaybeVault,
  fetchStake,
  fetchVault,
  findStakePda,
  findVaultPda,
  getInitializeInstructionAsync,
  getSetMarketInstructionAsync,
  receiptAddress,
  refundIx,
  requestWithdrawIx,
  USDC_MINT,
  usdcAta,
  VAULT_MARKETS,
  VAULT_PROGRAM,
} from "@easyperp/vault";
import { importJWK, SignJWT } from "jose";

const HERE = dirname(fileURLToPath(import.meta.url));
const E2E = join(HERE, "..", ".e2e");
const FIXTURES = join(HERE, "..", "..", "..", "onchain", "fixtures");
const RPC_URL = process.env.E2E_RPC ?? "http://127.0.0.1:8899";
const API = process.env.E2E_API ?? "http://127.0.0.1:8788/api";
const rpc = createSolanaRpc(RPC_URL);
const DAY = 86_400;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------- reporting ---------- */
const results: { step: string; ok: boolean; detail: string }[] = [];
function check(step: string, ok: boolean, detail = "") {
  results.push({ step, ok, detail });
  console.log(`${ok ? "  ✓" : "  ✗"} ${step}${detail ? ` — ${detail}` : ""}`);
  if (!ok) throw new Error(`failed: ${step} ${detail}`);
}
const usd = (units: bigint | number) => `$${(Number(units) / 1e6).toFixed(6)}`;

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
/** Chain clock (seconds), from the Clock sysvar. */
async function chainNow() {
  const a = await rpc.getAccountInfo(address("SysvarC1ock11111111111111111111111111111111"), { encoding: "base64" }).send();
  return Number(Buffer.from(a.value!.data[0], "base64").readBigInt64LE(32));
}
async function travelTo(sec: number) {
  await cheat("surfnet_timeTravel", [{ absoluteTimestamp: sec * 1000 }]);
  // Let a couple of slots pass so the new clock is visible.
  for (let i = 0; i < 20 && (await chainNow()) < sec; i++) await sleep(250);
}
async function raw(addr: Address) {
  const a = await rpc.getAccountInfo(addr, { encoding: "base64" }).send();
  return a.value ? { data: Buffer.from(a.value.data[0], "base64"), lamports: a.value.lamports, owner: a.value.owner } : null;
}
async function setAccount(addr: Address, data: Buffer, owner: Address, lamportsN: number) {
  await cheat("surfnet_setAccount", [addr, { lamports: lamportsN, data: data.toString("hex"), owner }]);
}
async function removeAccount(addr: Address) {
  await cheat("surfnet_setAccount", [addr, { lamports: 0, data: "", owner: "11111111111111111111111111111111" }]);
}
async function usdcBalance(owner: Address) {
  const r = await rpc.getTokenAccountBalance(await usdcAta(owner)).send().catch(() => null);
  return BigInt(r?.value.amount ?? "0");
}
async function setUsdc(owner: Address, amount: bigint) {
  await cheat("surfnet_setTokenAccount", [owner, USDC_MINT, { amount: Number(amount) }]);
}
async function custodyRate(custody: Address) {
  return (await raw(custody))!.data.readBigUInt64LE(262) | ((await raw(custody))!.data.readBigUInt64LE(270) << 64n);
}
/** Jupiter's interest accrual: raise the custody's cumulative rate (simulates hours of borrowing). */
async function bumpRate(custody: Address, delta: bigint) {
  const a = (await raw(custody))!;
  const cur = a.data.readBigUInt64LE(262) | (a.data.readBigUInt64LE(270) << 64n);
  const next = cur + delta;
  a.data.writeBigUInt64LE(next & ((1n << 64n) - 1n), 262);
  a.data.writeBigUInt64LE(next >> 64n, 270);
  await setAccount(custody, a.data, PERPS_PROGRAM, Number(a.lamports));
  return next;
}

async function send(ixs: Instruction[], feePayer: KeyPairSigner) {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const b64 = getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(msg));
  const sim = await rpc.simulateTransaction(b64, { encoding: "base64", sigVerify: true }).send();
  if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err, (_k, v) => (typeof v === "bigint" ? String(v) : v))}\n${(sim.value.logs ?? []).join("\n")}`);
  const sig = await rpc.sendTransaction(b64, { encoding: "base64", skipPreflight: true }).send();
  await confirm(sig);
  return sig;
}
async function confirm(sig: string) {
  for (let i = 0; i < 60; i++) {
    const st = (await rpc.getSignatureStatuses([sig as never]).send()).value[0];
    if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return;
    await sleep(250);
  }
  throw new Error(`not confirmed: ${sig}`);
}

/* ---------- API helpers ---------- */
let token = "";
async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = (await r.json()) as T & { error?: string; logs?: string[] };
  if (!r.ok) throw new Error(`${path} ${r.status}: ${j.error}${j.logs ? `\n${j.logs.join("\n")}` : ""}`);
  return j;
}
async function signWire(b64: string, signer: KeyPairSigner) {
  const tx = getTransactionDecoder().decode(new Uint8Array(getBase64Encoder().encode(b64)));
  const signed = await partiallySignTransaction([signer.keyPair], tx);
  return getBase64EncodedWireTransaction(signed);
}
async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, ms = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await f().catch(() => null);
    if (v) return v;
    await sleep(1500);
  }
  throw new Error(`timed out waiting for: ${what}`);
}

/* ---------- Jupiter keeper simulation ---------- */
type Side = "long" | "short";
/** Write the Position the keeper would create on fill (real 216-byte layout from a mainnet fixture). */
async function keeperFill(p: { owner: Address; sym: "SOL" | "ETH" | "BTC"; side: Side; position: Address; sizeUsd: number; collUsd: number; price: number }) {
  const now = await chainNow();
  const coll = p.side === "long" ? CUSTODY[p.sym] : CUSTODY.USDC;
  const d = Buffer.from(readFileSync(join(FIXTURES, "position_short_1.bin")));
  const put = (o: number, a: Address) => Buffer.from(new Uint8Array(getAddressBytes(a))).copy(d, o);
  put(8, p.owner);
  put(72, CUSTODY[p.sym]);
  put(104, coll);
  d.writeBigInt64LE(BigInt(now), 136); // openTime
  d.writeBigInt64LE(BigInt(now), 144); // updateTime
  d.writeUInt8(p.side === "long" ? 1 : 2, 152);
  d.writeBigUInt64LE(BigInt(Math.round(p.price * 1e6)), 153);
  d.writeBigUInt64LE(BigInt(Math.round(p.sizeUsd * 1e6)), 161);
  d.writeBigUInt64LE(BigInt(Math.round(p.collUsd * 1e6)), 169);
  d.writeBigInt64LE(0n, 177);
  const rate = await custodyRate(coll);
  d.writeBigUInt64LE(rate & ((1n << 64n) - 1n), 185);
  d.writeBigUInt64LE(rate >> 64n, 193);
  // Jupiter re-derives the position PDA from its stored bump when the close request reads it: use the real one.
  const [derived, bump] = await getProgramDerivedAddress({
    programAddress: PERPS_PROGRAM,
    seeds: [
      new TextEncoder().encode("position"),
      getAddressBytes(p.owner),
      getAddressBytes(JLP_POOL),
      getAddressBytes(CUSTODY[p.sym]),
      getAddressBytes(coll),
      Uint8Array.of(p.side === "long" ? 1 : 2),
    ],
  });
  if (derived !== p.position) throw new Error(`position PDA mismatch: ${derived} vs ${p.position}`);
  d.writeUInt8(bump, 209);
  await setAccount(p.position, d, PERPS_PROGRAM, 2_394_240);
  return { openTime: now, startRate: rate };
}
/** The keeper closed the position: size 0, update time now. */
async function keeperClose(position: Address) {
  const a = (await raw(position))!;
  a.data.writeBigUInt64LE(0n, 161);
  a.data.writeBigInt64LE(BigInt(await chainNow()), 144);
  await setAccount(position, a.data, PERPS_PROGRAM, Number(a.lamports));
}
function getAddressBytes(a: Address) {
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
/** The vault receipts the trader has open (each keyed by its Jupiter request). */
async function receiptsOf(owner: Address) {
  const res = await rpc
    .getProgramAccounts(VAULT_PROGRAM, {
      encoding: "base64",
      filters: [{ memcmp: { offset: 8n, bytes: owner as never, encoding: "base58" } }],
    })
    .send();
  const out: { address: Address; requestKey: Address; fee: bigint }[] = [];
  for (const r of res) {
    const d = Buffer.from((r.account.data as unknown as [string])[0], "base64");
    if (d.length !== 8 + 32 + 32 + 2 + 32 + 8 + 8 + 8 + 1) continue; // FeeReceipt size
    out.push({ address: r.pubkey, requestKey: address(b58(d.subarray(74, 106))), fee: d.readBigUInt64LE(114) });
  }
  return out;
}
function b58(bytes: Uint8Array) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) {
    s = A[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}

/* ================= run ================= */
const key = (n: string) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(join(E2E, `${n}.json`), "utf8"))));
const [admin, staker, trader, crank] = await Promise.all(["admin", "staker", "trader", "crank"].map(key));

console.log("\n1. Fork and wallets");
for (const k of [admin, staker, trader, crank]) {
  const sig = await rpc.requestAirdrop(k.address, lamports(20_000_000_000n)).send();
  await confirm(sig);
}
await setUsdc(staker.address, 20_000_000_000n);
await setUsdc(trader.address, 1_000_000_000n);
await setUsdc(admin.address, 0n); // the treasury's token account
check("vault program is deployed on the fork", !!(await raw(VAULT_PROGRAM)));
check("staker and trader hold USDC", (await usdcBalance(staker.address)) === 20_000_000_000n && (await usdcBalance(trader.address)) === 1_000_000_000n);

console.log("\n2. Initialize the vault and markets");
const [vaultAddr] = await findVaultPda();
if (!(await fetchMaybeVault(rpc, vaultAddr)).exists) {
  await send(
    [
      await getInitializeInstructionAsync({
        admin,
        treasury: await usdcAta(admin.address),
        p: {
          paramSetter: admin.address,
          pauser: admin.address,
          feeBps: 2,
          stakerShareBps: 7000,
          epochCapBps: 500,
          maxTotalAssets: 1_000_000_000_000n,
          maxPositionUsd: 100_000_000_000n,
        },
      }),
    ],
    admin,
  );
  for (const sym of ["SOL", "ETH", "BTC"] as const)
    await send(
      [await getSetMarketInstructionAsync({ admin, id: VAULT_MARKETS[sym], custody: CUSTODY[sym], capBps: 3000, maxCoveredUsd: 1_000_000_000_000n, paused: false })],
      admin,
    );
}
const v0 = (await fetchVault(rpc, vaultAddr)).data;
check("vault initialized", v0.feeBps === 2 && v0.stakerShareBps === 7000, `fee ${v0.feeBps} bps, stakers ${v0.stakerShareBps / 100}%`);

console.log("\n3. Stake");
await send([await depositIx({ staker, assets: 10_000_000_000n })], staker);
const [stakeAddr] = await findStakePda({ staker: staker.address });
const shares = (await fetchStake(rpc, stakeAddr)).data.shares;
check("staker deposited $10,000", (await fetchVault(rpc, vaultAddr)).data.totalAssets >= 10_000_000_000n, `${shares} shares`);

console.log("\n4. Sign in to the API");
const { jwk } = JSON.parse(readFileSync(join(E2E, "auth.json"), "utf8"));
token = await new SignJWT({ sid: "e2e" })
  .setProtectedHeader({ alg: "ES256" })
  .setIssuer("privy.io")
  .setAudience("e2e_app")
  .setSubject(`did:privy:e2e-${trader.address.slice(0, 8)}`)
  .setIssuedAt()
  .setExpirationTime("2h")
  .sign(await importJWK(jwk, "ES256"));
const health = await api<{ ok: boolean; sponsor: boolean }>("/health");
check("API is up with the fee payer configured", health.ok && health.sponsor);
const vinfo = await api<{ enabled: boolean; feeBps?: number; capBps?: number }>("/vault");
check("API reports the vault", vinfo.enabled && vinfo.feeBps === 2 && vinfo.capBps === 3000, JSON.stringify(vinfo));
await api("/me", { wallet: trader.address });
const venue = await loadVenue(rpc);

/** Open a short through the API, sign as the trader, submit. Returns ids and addresses. */
async function openShort(sym: "SOL" | "ETH" | "BTC", tag: string) {
  const { prices } = await api<{ prices: Record<string, number> }>("/prices");
  const price = prices[sym]!;
  const prep = await api<{ order: { id: string }; transaction: string; appFee: number | null }>("/orders", {
    idemKey: `EP-${tag}${Date.now().toString(36).toUpperCase().slice(-6)}`,
    sym,
    dir: "down",
    collUsd: 20,
    sizeUsd: 100,
    stop: price * 1.03,
    target: price * 0.97,
  });
  const before = await usdcBalance(trader.address);
  await api(`/orders/${prep.order.id}/submit`, { transaction: await signWire(prep.transaction, trader) });
  const position = await positionAddress(venue, trader.address, sym, "down");
  const receipt = await until(`${sym} fee receipt on chain`, async () => (await receiptsOf(trader.address)).find((r) => !seen.has(r.address)));
  seen.add(receipt.address);
  return { id: prep.order.id, price, appFee: prep.appFee, position, receipt, spent: before - (await usdcBalance(trader.address)) };
}
const seen = new Set<string>();

console.log("\n5. Trade A (SOL short): fee → fill → coverage → 24h → payout");
const treasury0 = await usdcBalance(admin.address);
const A = await openShort("SOL", "A");
check("open quoted the app fee: $100 at 2 bps = $0.02", A.appFee === 0.02, `appFee ${A.appFee}`);
check("fee escrowed under a receipt keyed by the Jupiter request", A.receipt.fee === 20_000n, `${usd(A.receipt.fee)}`);
check("trader paid collateral + fee", A.spent === 20_020_000n, `${usd(A.spent)} left the wallet`);
const reqA = await until("Jupiter request created", async () => (await raw(A.receipt.requestKey)) && true);
check("Jupiter's real program accepted the request on the fork", !!reqA);
const fillA = await keeperFill({ owner: trader.address, sym: "SOL", side: "short", position: A.position, sizeUsd: 100, collUsd: 20, price: A.price });
await removeAccount(A.receipt.requestKey);
const covA = await coverageAddress(A.position, BigInt(fillA.openTime));
await until("the API's crank registers coverage", async () => (await fetchMaybeJupCoverage(rpc, covA)).exists);
const vA = (await fetchVault(rpc, vaultAddr)).data;
check("crank registered coverage after the fill", true, `reserved ${usd(vA.reserved)}`);
check("fee split: $0.014 to stakers (vesting), $0.006 to treasury", (await usdcBalance(admin.address)) - treasury0 === 6_000n, `treasury +${usd((await usdcBalance(admin.address)) - treasury0)}`);
const posA = await until("API shows active coverage", async () =>
  (await api<{ positions: { id: string; coverage: { state: string } | null }[] }>("/positions")).positions.find((p) => p.coverage?.state === "active"),
);
check("API position shows 'covered'", !!posA, JSON.stringify(posA.coverage));
// 24h of USDC borrowing at ~0.00069%/h ≈ 0.0166% → rate delta 165,600 (1e9 scale) → $0.01656 on $100
await bumpRate(CUSTODY.USDC, 165_600n);
await travelTo(fillA.openTime + DAY + 60);
const traderBefore = await usdcBalance(trader.address);
// The API's crank sees (on the chain clock) that the window is over, checkpoints, then pays. Nobody else acts.
let owedAmt = 0n;
await until(
  "the API's crank checkpoints and settles A after 24h",
  async () => {
    const c = await fetchMaybeJupCoverage(rpc, covA);
    if (c.exists && c.data.status === 1) owedAmt = c.data.owed;
    return !c.exists;
  },
  180_000,
);
const paidA = (await usdcBalance(trader.address)) - traderBefore;
check(
  "the API crank settled A on its own after 24h (chain clock)",
  paidA > 16_400n && paidA <= 16_560n,
  `+${usd(paidA)} (≈ $0.01654: 24h of borrow, prorated for a late checkpoint)`,
);
if (owedAmt) check("payment equals what the checkpoint recorded", paidA === owedAmt, usd(owedAmt));
const apiA = await until("API shows A paid back", async () =>
  (await api<{ positions: { sym: string; coverage: { state: string; paid?: number | null } | null }[] }>("/positions")).positions.find(
    (p) => p.sym === "SOL" && p.coverage?.state === "paid",
  ),
);
check("API position shows the amount paid back", Math.abs((apiA.coverage?.paid ?? 0) - Number(paidA) / 1e6) < 1e-9, `$${apiA.coverage?.paid}`);
check("coverage closed and reservation released", !(await fetchMaybeJupCoverage(rpc, covA)).exists && (await fetchVault(rpc, vaultAddr)).data.reserved === 0n);

console.log("\n6. Trade B (ETH short): fee → fill → close through the API → crank pays");
const B = await openShort("ETH", "B");
const fillB = await keeperFill({ owner: trader.address, sym: "ETH", side: "short", position: B.position, sizeUsd: 100, collUsd: 20, price: B.price });
await removeAccount(B.receipt.requestKey);
const covB = await coverageAddress(B.position, BigInt(fillB.openTime));
await until("coverage for B", async () => (await fetchMaybeJupCoverage(rpc, covB)).exists);
const posB = await until("API position B", async () =>
  (await api<{ positions: { id: string; sym: string; coverage: unknown }[] }>("/positions")).positions.find((p) => p.sym === "ETH"),
);
await bumpRate(CUSTODY.USDC, 41_400n); // ~6h of borrowing
await travelTo(fillB.openTime + 6 * 3600);
const close = await api<{ transaction: string }>(`/positions/${posB.id}/close`, {});
const closeTx = getTransactionDecoder().decode(new Uint8Array(getBase64Encoder().encode(close.transaction)));
check("the close transaction carries the trader's vault checkpoint", Buffer.from(closeTx.messageBytes).includes(Buffer.from(getAddressBytes(VAULT_PROGRAM))));
await api(`/positions/${posB.id}/submit`, { transaction: await signWire(close.transaction, trader) });
const cpB = await until("checkpoint recorded by the close", async () => {
  const c = await fetchMaybeJupCoverage(rpc, covB);
  return c.exists && c.data.status === 1 ? c.data : null;
});
check("checkpoint landed with the close (trader-signed, before 24h)", cpB.owed > 0n, `${usd(cpB.owed)} owed for ~6h`);
// Jupiter's keeper executes the close: the position's size drops to 0 (the watcher treats that as closed).
await keeperClose(B.position);
const traderBeforeB = await usdcBalance(trader.address);
await until("the API's crank settles B after the close", async () => !(await fetchMaybeJupCoverage(rpc, covB)).exists, 120_000);
check("trader was paid back for B's covered hours", (await usdcBalance(trader.address)) - traderBeforeB === cpB.owed, `+${usd(cpB.owed)}`);
const rec = await until("receipt shows the refund", async () =>
  (await api<{ receipts: { sym: string; borrowRefund: number | null }[] }>("/positions")).receipts.find((r) => r.sym === "ETH" && r.borrowRefund),
);
check("API receipt shows 'borrow fee paid back'", Math.abs((rec.borrowRefund ?? 0) - Number(cpB.owed) / 1e6) < 1e-9, `$${rec.borrowRefund}`);

console.log("\n7. Trade C (BTC short): never fills → fee refunded");
const C = await openShort("BTC", "C");
await removeAccount(C.receipt.requestKey); // the keeper rejected it; no position appears
await travelTo((await chainNow()) + 16 * 60);
const tc = await usdcBalance(trader.address);
const rc = await fetchMaybeFeeReceipt(rpc, await receiptAddress(C.receipt.requestKey));
if (rc.exists) await send([await refundIx({ receipt: rc.data })], admin); // anyone may refund after 15 min
check("unfilled fee returned to the trader", (await usdcBalance(trader.address)) - tc === C.receipt.fee, `+${usd(C.receipt.fee)}`);

console.log("\n8. Staker withdraws after the 7-day cooldown");
await send([await requestWithdrawIx({ staker, shares })], staker);
const reqVal = (await fetchStake(rpc, stakeAddr)).data.valueAtRequest;
await travelTo((await chainNow()) + 7 * DAY + 60);
const sb = await usdcBalance(staker.address);
await send([await completeWithdrawIx({ staker })], staker);
const got = (await usdcBalance(staker.address)) - sb;
check("withdrawal paid the lower of the two values", got <= reqVal && got > 9_999_000_000n, `${usd(got)} (value at request ${usd(reqVal)})`);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
