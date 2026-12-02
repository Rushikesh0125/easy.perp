/* Funding vault end-to-end, step 1: throwaway keys and the e2e API settings. Nothing here touches mainnet.
   Writes apps/api/.e2e/ (gitignored):
     admin.json, staker.json, trader.json, crank.json   Solana keypairs (64-byte JSON arrays, solana-keygen format)
     auth.json                                          ES256 key pair that mints fake Privy tokens for the e2e API
     e2e.env                                            env file for `wrangler dev --env-file` (RPC = local fork)
   Usage: tsx scripts/e2e-vault-setup.ts */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import { exportJWK, exportSPKI, generateKeyPair } from "jose";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", ".e2e");
mkdirSync(DIR, { recursive: true });

async function solanaKeypair(name: string) {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed, true);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", signer.keyPair.publicKey));
  writeFileSync(join(DIR, `${name}.json`), JSON.stringify([...seed, ...pub]));
  return { address: signer.address, bytes: [...seed, ...pub] };
}

const keys: Record<string, string> = {};
let crankBytes: number[] = [];
for (const n of ["admin", "staker", "trader", "crank"]) {
  const k = await solanaKeypair(n);
  keys[n] = k.address;
  if (n === "crank") crankBytes = k.bytes;
}
const kp = await generateKeyPair("ES256", { extractable: true });
const pem = (await exportSPKI(kp.publicKey)).trim().replace(/\n/g, "\\n");
writeFileSync(join(DIR, "auth.json"), JSON.stringify({ jwk: await exportJWK(kp.privateKey) }));

const rpc = process.env.E2E_RPC ?? "http://127.0.0.1:8899";
writeFileSync(
  join(DIR, "e2e.env"),
  [
    `RPC_URL=${rpc}`,
    "VAULT_ENABLED=1",
    `FEE_PAYER_KEY=${JSON.stringify(crankBytes)}`,
    "PRIVY_APP_ID=e2e_app",
    `PRIVY_VERIFICATION_KEY=${pem}`,
    // Test-only: lets the e2e register a wallet without a real Privy account (needs PRIVY_APP_ID=e2e_app too).
    "INSECURE_SKIP_WALLET_CHECK=e2e",
    "SPONSOR_HOURLY_LIMIT=100",
    "",
  ].join("\n"),
);
writeFileSync(join(DIR, "keys.json"), JSON.stringify(keys, null, 2));
console.log("e2e keys:", keys);
console.log(`wrote ${DIR}`);
