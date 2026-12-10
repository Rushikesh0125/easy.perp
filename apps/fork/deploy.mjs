// Puts the test network on the Google Cloud VM (see README.md). Needs gcloud signed in and .secrets/ (from
// `node .secrets/gen.mjs .secrets`, run in apps/api: fee-payer.json, rpc-key). Run with `pnpm deploy`.
// Env: FORK_API (the deployed easyperp-fork API, for live prices), RESET_FORK=1 (start over from a fresh copy of
// mainnet), DATASOURCE_RPC_URL, FORK_VM / FORK_ZONE / FORK_IP.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const VM = process.env.FORK_VM ?? "easy-perp-fork";
const ZONE = process.env.FORK_ZONE ?? "us-east1-c";
const IP = process.env.FORK_IP ?? "35.243.135.235";
const HOST = `${IP.replaceAll(".", "-")}.sslip.io`;
const WIN = process.platform === "win32";
// On Windows gcloud is a .cmd script, which only runs through the shell: quote arguments that have spaces.
const gcloud = (...args) =>
  execFileSync(WIN ? "gcloud.cmd" : "gcloud", WIN ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args, {
    stdio: "inherit",
    shell: WIN,
    env: { ...process.env, CLOUDSDK_CORE_DISABLE_PROMPTS: "1" },
  });

const { createKeyPairSignerFromBytes } = await import(
  pathToFileURL(createRequire(join(HERE, "..", "api", "package.json")).resolve("@solana/kit")).href
);
const fee = Uint8Array.from(JSON.parse(readFileSync(join(HERE, ".secrets", "fee-payer.json"), "utf8")));
const sponsor = (await createKeyPairSignerFromBytes(fee)).address;

const tmp = mkdtempSync(join(tmpdir(), "fork-"));
const stage = join(tmp, "fork-setup"); // copied as a folder into the VM user's home
try {
  cpSync(join(HERE, "vm"), stage, { recursive: true });
  cpSync(join(HERE, "dist", "keeper.mjs"), join(stage, "keeper.mjs"));
  cpSync(join(HERE, "dist", "vault.mjs"), join(stage, "vault.mjs"));
  cpSync(join(HERE, "..", "..", "onchain", "target", "deploy", "funding_vault.so"), join(stage, "funding_vault.so"));
  for (const k of ["admin.json", "staker.json"]) cpSync(join(HERE, ".secrets", k), join(stage, "keys", k));
  // A real Jupiter Position account, used as the template when the keeper fills an order.
  const fixture = join(HERE, "..", "..", "onchain", "fixtures", "position_short_1.bin");
  cpSync(fixture, join(stage, "fixtures", "position_short_1.bin"));
  const env = {
    FORK_HOST: HOST,
    FORK_KEY: readFileSync(join(HERE, ".secrets", "rpc-key"), "utf8").trim(),
    SPONSOR_ADDRESS: sponsor,
    FORK_API: process.env.FORK_API,
    DATASOURCE_RPC_URL: process.env.DATASOURCE_RPC_URL,
  };
  writeFileSync(join(stage, "env"), Object.entries(env).filter(([, v]) => v).map(([k, v]) => `${k}=${v}\n`).join(""));
  gcloud("compute", "ssh", VM, "--zone", ZONE, "--command", "rm -rf ~/fork-setup");
  gcloud("compute", "scp", "--zone", ZONE, "--recurse", stage, `${VM}:.`);
  gcloud("compute", "ssh", VM, "--zone", ZONE, "--command",
    `sudo RESET_FORK=${process.env.RESET_FORK ?? 0} bash ~/fork-setup/setup.sh && rm -rf ~/fork-setup`);
  console.log(`\nTest network RPC: https://${HOST}/<.secrets/rpc-key>`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
