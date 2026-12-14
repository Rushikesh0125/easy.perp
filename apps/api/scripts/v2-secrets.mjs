// Sets the secrets of the easyperp-v2 app, from apps/api: `node scripts/v2-secrets.mjs`.
// Reads .dev.vars and apps/fork/.secrets, sends them to wrangler on stdin, and prints names only.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const vars = {};
for (const line of readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").split(/\r?\n/)) {
  const at = line.indexOf("=");
  if (at > 0 && !line.startsWith("#")) vars[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^"(.*)"$/, "$1");
}
const fork = (f) => readFileSync(new URL(`../../fork/.secrets/${f}`, import.meta.url), "utf8").trim();
const host = `${(process.env.FORK_IP ?? "35.243.135.235").replaceAll(".", "-")}.sslip.io`;
const rpc = `https://${host}/${fork("rpc-key")}`;

const names = ["PRIVY_APP_ID", "PRIVY_VERIFICATION_KEY", "PRIVY_APP_SECRET", "ANTHROPIC_API_KEY", "COINGECKO_API_KEY"];
const missing = names.filter((n) => !vars[n]);
if (missing.length) {
  console.error(`missing in .dev.vars: ${missing.join(", ")}`);
  process.exit(1);
}
const secrets = Object.fromEntries(names.map((n) => [n, vars[n]]));
Object.assign(secrets, { RPC_URL: rpc, CANDLES_PROXY: `${rpc}/coinbase`, FEE_PAYER_KEY: fork("fee-payer.json") });

const r = spawnSync("npx wrangler secret bulk --env v2", {
  input: JSON.stringify(secrets),
  stdio: ["pipe", "inherit", "inherit"],
  shell: true,
});
process.exitCode = r.status ?? 1;
