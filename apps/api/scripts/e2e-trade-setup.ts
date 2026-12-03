/* Trading on a local mainnet fork, setup: writes apps/api/.e2e/trade.env for `wrangler dev --env-file`.
   Reuses .e2e/auth.json (the ES256 key that mints fake Privy tokens) and .e2e/crank.json (fee payer) when they
   exist, otherwise creates them. The vault stays OFF, so nothing needs deploying: only Jupiter's real program on the
   fork is used. Each run of e2e-trade.ts makes a fresh trader wallet, so this only needs running once.
   FORK_VAULT=1 turns the funding vault on in fork-live.env (deploy it and run fork:vault first).
   Usage: tsx scripts/e2e-trade-setup.ts */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import { exportJWK, exportSPKI, generateKeyPair, importJWK } from "jose";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", ".e2e");
mkdirSync(DIR, { recursive: true });

// Fee payer (sponsored network fees).
const feePath = join(DIR, "crank.json");
if (!existsSync(feePath)) {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const s = await createKeyPairSignerFromPrivateKeyBytes(seed, true);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", s.keyPair.publicKey));
  writeFileSync(feePath, JSON.stringify([...seed, ...pub]));
}
const feeBytes = JSON.parse(readFileSync(feePath, "utf8")) as number[];

// Auth key: the API verifies tokens against the public half; the test signs with the private half.
const authPath = join(DIR, "auth.json");
let pem: string;
if (existsSync(authPath)) {
  const { jwk } = JSON.parse(readFileSync(authPath, "utf8"));
  const { d: _d, ...pubJwk } = jwk;
  pem = await exportSPKI((await importJWK(pubJwk, "ES256", { extractable: true })) as CryptoKey);
} else {
  const kp = await generateKeyPair("ES256", { extractable: true });
  writeFileSync(authPath, JSON.stringify({ jwk: await exportJWK(kp.privateKey) }));
  pem = await exportSPKI(kp.publicKey);
}

const rpc = process.env.E2E_RPC ?? "http://127.0.0.1:8899";
writeFileSync(
  join(DIR, "trade.env"),
  [
    `RPC_URL=${rpc}`,
    `FEE_PAYER_KEY=${JSON.stringify(feeBytes)}`,
    "PRIVY_APP_ID=e2e_app",
    `PRIVY_VERIFICATION_KEY=${pem.trim().replace(/\n/g, "\\n")}`,
    // Test-only: lets the e2e register a wallet without a real Privy account (needs PRIVY_APP_ID=e2e_app too).
    "INSECURE_SKIP_WALLET_CHECK=e2e",
    "SPONSOR_HOURLY_LIMIT=100",
    "",
  ].join("\n"),
);
console.log(`wrote ${join(DIR, "trade.env")} (vault off, RPC ${rpc})`);

// The app on the fork with REAL Privy sign-in: your .dev.vars, but with the fork's RPC, the fork fee payer and the
// vault off. Used by launch config "api-fork-live" (port 8787, so the Vite dev server's /api proxy reaches it).
const devVars = join(DIR, "..", ".dev.vars");
if (existsSync(devVars)) {
  const override: Record<string, string> = { RPC_URL: rpc, FEE_PAYER_KEY: JSON.stringify(feeBytes), SPONSOR_HOURLY_LIMIT: "200" };
  if (process.env.FORK_VAULT === "1") override.VAULT_ENABLED = "1";
  const drop = new Set(["VAULT_ENABLED", "INSECURE_SKIP_WALLET_CHECK"]);
  const kept = readFileSync(devVars, "utf8")
    .split(/\r?\n/)
    .filter((l) => {
      const k = l.split("=")[0]!.trim();
      return l.includes("=") && !l.trimStart().startsWith("#") && !(k in override) && !drop.has(k);
    });
  writeFileSync(join(DIR, "fork-live.env"), [...kept, ...Object.entries(override).map(([k, v]) => `${k}=${v}`), ""].join("\n"));
  console.log(`wrote ${join(DIR, "fork-live.env")} (your Privy app, RPC ${rpc}, vault ${override.VAULT_ENABLED ? "on" : "off"})`);
} else {
  console.log("no apps/api/.dev.vars: skipped fork-live.env (real Privy sign-in on the fork)");
}
