/* Local end-to-end check of the live order API without real credentials or signing.
   keygen: prints a throwaway ES256 public key (for `wrangler dev --var`) and its private JWK.
   run:    mints a Privy-shaped token, registers a real funded mainnet wallet (read-only), prepares an order and
           SIMULATES the returned transaction (sigVerify off). Also checks validation, idempotency and hash enforcement.
   Usage: tsx scripts/e2e-prepare.ts keygen   |   tsx scripts/e2e-prepare.ts run <port> <keyfile.json>
   The test Worker must run with PRIVY_APP_ID=e2e_app and INSECURE_SKIP_WALLET_CHECK=e2e (both `--var`), because this
   script binds someone else's funded wallet read-only, which the real wallet-ownership check correctly refuses. */
import { readFileSync } from "node:fs";
import { CUSTODY, getPositionDecoder, getPositionSize, PERPS_PROGRAM, POSITION_DISCRIMINATOR } from "@easyperp/jupiter";
import { type Address, createSolanaRpc, fetchEncodedAccounts, getBase64Decoder, getBase64Encoder } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { exportJWK, exportSPKI, generateKeyPair, importJWK, SignJWT } from "jose";

const mode = process.argv[2];
if (mode === "keygen") {
  const kp = await generateKeyPair("ES256", { extractable: true });
  const pem = (await exportSPKI(kp.publicKey)).trim().replace(/\n/g, "\\n");
  console.log(JSON.stringify({ pem, jwk: await exportJWK(kp.privateKey) }));
  process.exit(0);
}
const port = process.argv[3]!;
const { jwk } = JSON.parse(readFileSync(process.argv[4]!, "utf8"));
const base = `http://127.0.0.1:${port}/api`;
const token = await new SignJWT({ sid: "e2e" })
  .setProtectedHeader({ alg: "ES256" })
  .setIssuer("privy.io")
  .setAudience("e2e_app")
  .setSubject(`did:privy:e2e${Date.now()}`)
  .setIssuedAt()
  .setExpirationTime("10m")
  .sign(await importJWK(jwk, "ES256"));
const call = async (path: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: (await r.json()) as any };
};
const rpc = createSolanaRpc(process.env.RPC_URL || "https://api.mainnet-beta.solana.com");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Find a wallet holding >= $25 USDC among recent Jupiter position owners (read-only).
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as Address;
const disc = Buffer.from(POSITION_DISCRIMINATOR).toString("hex");
let wallet: Address | null = null;
for (const sig of await rpc.getSignaturesForAddress(CUSTODY.SOL, { limit: 40 }).send()) {
  if (wallet) break;
  if (sig.err) continue;
  await sleep(350);
  const tx = await rpc
    .getTransaction(sig.signature, { maxSupportedTransactionVersion: 1 as 0, encoding: "json" })
    .send()
    .catch(() => null);
  if (!tx) continue;
  const m = tx.meta as any;
  const keys = [...tx.transaction.message.accountKeys, ...(m?.loadedAddresses?.writable ?? []), ...(m?.loadedAddresses?.readonly ?? [])] as Address[];
  for (const a of await fetchEncodedAccounts(rpc, keys.slice(0, 100))) {
    if (!a.exists || a.programAddress !== PERPS_PROGRAM || Buffer.from(a.data.slice(0, 8)).toString("hex") !== disc) continue;
    const owner = getPositionDecoder().decode(a.data.slice(0, getPositionSize())).owner;
    const ata = (await findAssociatedTokenPda({ mint: USDC, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
    const b = await rpc.getTokenAccountBalance(ata).send().catch(() => null);
    if (b && Number(b.value.amount) >= 25_000_000) {
      wallet = owner;
      break;
    }
  }
}
if (!wallet) throw new Error("no funded wallet found; rerun");
console.log("using a funded mainnet wallet (read-only):", `${wallet.slice(0, 4)}…${wallet.slice(-4)}`);

let pass = 0, total = 0;
const ok = (name: string, cond: boolean, extra = "") => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "✓" : "✗"} ${name}${extra ? ` (${extra})` : ""}`);
};
ok("register wallet", (await call("/me", { wallet })).status === 200);
const P = (await call("/prices")).body.prices.SOL as number;
ok("live prices", P > 0, `SOL $${P}`);
const order = {
  idemKey: `EP-E2E${Date.now().toString(36).toUpperCase().slice(-5)}`,
  sym: "SOL", dir: "down", collUsd: 12, sizeUsd: 36, stop: P * 1.04, target: P * 0.94, timedExitH: 4,
};
ok("rejects a stop on the wrong side", (await call("/orders", { ...order, idemKey: "EP-BAD001", stop: P * 0.98 })).status === 422);
const prep = await call("/orders", order);
ok("prepares the order", prep.status === 200 && !!prep.body.transaction, `${prep.status} ${prep.body.error ?? ""}`);
if (prep.body.transaction) {
  const sim = await rpc.simulateTransaction(prep.body.transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }).send();
  ok("prepared transaction simulates on mainnet", !sim.value.err, sim.value.err ? JSON.stringify(sim.value.err) : `${sim.value.unitsConsumed} CU`);
  const again = await call("/orders", order);
  ok("same idempotency key reuses the order", again.body.order?.id === prep.body.order.id);
  ok("the earlier copy is now stale and refused", (await call(`/orders/${prep.body.order.id}/submit`, { transaction: prep.body.transaction })).status === 409);
  const latest = again.body.transaction as string;
  const bytes = new Uint8Array(getBase64Encoder().encode(latest));
  bytes[bytes.length - 1]! ^= 1;
  const tampered = await call(`/orders/${prep.body.order.id}/submit`, { transaction: getBase64Decoder().decode(bytes) });
  ok("refuses a transaction that differs from the prepared one", tampered.status === 409, String(tampered.status));
  const unsigned = await call(`/orders/${prep.body.order.id}/submit`, { transaction: latest });
  ok("refuses an unsigned transaction", unsigned.status === 422, String(unsigned.status));
  ok("order is still waiting for a signature", (await call(`/orders/${prep.body.order.id}`)).body.order.state === "confirm");
}
ok("positions endpoint", (await call("/positions")).status === 200);
console.log(`${pass}/${total} checks passed`);
