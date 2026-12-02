/* Earn API end to end on the local fork (run after e2e-vault.ts, same fork and keys): vault stats, my stake, and a
   stake → withdrawal request → cancel cycle built by the API, signed by the user's wallet, relayed by the API.
   Usage: tsx scripts/e2e-earn.ts */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createKeyPairSignerFromBytes,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransaction,
} from "@solana/kit";
import { importJWK, SignJWT } from "jose";

const E2E = join(dirname(fileURLToPath(import.meta.url)), "..", ".e2e");
const API = process.env.E2E_API ?? "http://127.0.0.1:8788/api";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
function check(step: string, ok: boolean, detail = "") {
  console.log(`${ok ? "  ✓" : "  ✗"} ${step}${detail ? ` — ${detail}` : ""}`);
  if (!ok) throw new Error(`failed: ${step}`);
  passed++;
}

const trader = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(join(E2E, "trader.json"), "utf8"))));
const { jwk } = JSON.parse(readFileSync(join(E2E, "auth.json"), "utf8"));
const token = await new SignJWT({ sid: "e2e" })
  .setProtectedHeader({ alg: "ES256" })
  .setIssuer("privy.io")
  .setAudience("e2e_app")
  .setSubject(`did:privy:e2e-${trader.address.slice(0, 8)}`)
  .setIssuedAt()
  .setExpirationTime("1h")
  .sign(await importJWK(jwk, "ES256"));
async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new Error(`${path} ${r.status}: ${j.error}`);
  return j;
}
type Mine = { value: number; walletUsdc: number; shareOfVault: number; withdrawal: { valueAtRequest: number; unlockTs: number } | null };
async function act(action: string, amountUsd?: number) {
  const { id, transaction } = await api<{ id: string; transaction: string }>("/vault/tx", { action, amountUsd });
  const tx = getTransactionDecoder().decode(new Uint8Array(getBase64Encoder().encode(transaction)));
  const signed = getBase64EncodedWireTransaction(await partiallySignTransaction([trader.keyPair], tx));
  return api<{ signature: string }>(`/vault/tx/${id}/submit`, { transaction: signed });
}
async function mineAfter(pred: (m: Mine) => boolean) {
  for (let i = 0; i < 40; i++) {
    const m = await api<Mine>("/vault/me");
    if (pred(m)) return m;
    await sleep(500);
  }
  throw new Error("timed out");
}

console.log("\nEarn API on the fork");
const stats = await api<{ enabled: boolean; totalAssets: number; sharePrice?: number; cooldownDays: number }>("/vault/stats");
check("vault stats are public and live", stats.enabled && stats.cooldownDays === 7, `staked $${stats.totalAssets}`);
const m0 = await api<Mine>("/vault/me");
check("my stake and wallet USDC are readable", m0.walletUsdc > 100 && !m0.withdrawal, `stake $${m0.value}, wallet $${m0.walletUsdc}`);

await act("deposit", 100);
const m1 = await mineAfter((m) => m.value > m0.value + 99);
const added = m1.value - m0.value;
check("stake $100 through the API (built by the API, signed by the wallet)", added > 99.99 && added <= 100.000001, `+$${added.toFixed(6)}`);
check("wallet paid for it", Math.abs(m0.walletUsdc - m1.walletUsdc - 100) < 1e-6, `wallet $${m1.walletUsdc}`);

await act("request");
const m2 = await mineAfter((m) => !!m.withdrawal);
const days = (m2.withdrawal!.unlockTs - Date.now() / 1000) / 86_400;
check("withdrawal request freezes the value and starts the 7-day wait", Math.abs(m2.withdrawal!.valueAtRequest - m1.value) < 0.01 && days > 6.9, `ready in ${days.toFixed(2)} days (fork clock)`);

await act("cancel");
const m3 = await mineAfter((m) => !m.withdrawal);
check("cancel puts the stake back to earning", m3.value > m0.value + 99.99, `value $${m3.value}`);

// Swap attack: prepare a $1 stake, but submit a (validly signed) $50 stake under its id. The API must refuse.
const small = await api<{ id: string; transaction: string }>("/vault/tx", { action: "deposit", amountUsd: 1 });
const big = await api<{ id: string; transaction: string }>("/vault/tx", { action: "deposit", amountUsd: 50 });
const bigTx = getTransactionDecoder().decode(new Uint8Array(getBase64Encoder().encode(big.transaction)));
const bigSigned = getBase64EncodedWireTransaction(await partiallySignTransaction([trader.keyPair], bigTx));
const refused = await api(`/vault/tx/${small.id}/submit`, { transaction: bigSigned }).then(
  () => false,
  (e) => /doesn't match|409/.test(String(e)),
);
check("a transaction other than the one prepared is refused (hash check)", refused);
const m4 = await api<Mine>("/vault/me");
check("nothing moved", Math.abs(m4.value - m3.value) < 1e-6, `value $${m4.value}`);

console.log(`\n${passed}/${passed} checks passed`);
