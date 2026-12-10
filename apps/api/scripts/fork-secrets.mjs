// Once, from apps/api: `node scripts/fork-secrets.mjs`. Makes the test network's throwaway fee payer and the RPC
// path key in apps/fork/.secrets (keeps existing ones). Prints only public values.
import { webcrypto as c } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createKeyPairSignerFromBytes } from "@solana/kit";
const dir = process.argv[2] ?? fileURLToPath(new URL("../../fork/.secrets", import.meta.url));
mkdirSync(dir, { recursive: true });
if (!existsSync(`${dir}/fee-payer.json`)) {
  const kp = await c.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pk8 = new Uint8Array(await c.subtle.exportKey("pkcs8", kp.privateKey));
  const pub = new Uint8Array(await c.subtle.exportKey("raw", kp.publicKey));
  writeFileSync(`${dir}/fee-payer.json`, JSON.stringify([...pk8.slice(-32), ...pub]));
}
// Vault admin and test staker on the fork (seed + public key, solana-keygen format).
for (const name of ["admin", "staker"]) {
  if (existsSync(`${dir}/${name}.json`)) continue;
  const kp = await c.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pk8 = new Uint8Array(await c.subtle.exportKey("pkcs8", kp.privateKey));
  const pub = new Uint8Array(await c.subtle.exportKey("raw", kp.publicKey));
  writeFileSync(`${dir}/${name}.json`, JSON.stringify([...pk8.slice(-32), ...pub]));
}
if (!existsSync(`${dir}/rpc-key`)) writeFileSync(`${dir}/rpc-key`, Buffer.from(c.getRandomValues(new Uint8Array(24))).toString("hex"));
const bytes = Uint8Array.from(JSON.parse(readFileSync(`${dir}/fee-payer.json`, "utf8")));
console.log("fee payer:", (await createKeyPairSignerFromBytes(bytes)).address);
