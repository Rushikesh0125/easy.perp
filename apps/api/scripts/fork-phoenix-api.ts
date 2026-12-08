/* Phoenix through the API on a LOCAL MAINNET FORK, as the web app does it: sign up, read the account, deposit + open
   SOL long now, read, close. A throwaway wallet signs; the API relays. Fork only (surfpool with
   --skip-signature-verification). The Worker runs the "api-fork" launch config: .e2e/trade.env with PHOENIX_FORK=1.
   Usage: tsx scripts/fork-phoenix-api.ts [port=8789] [auth.json=.e2e/auth.json] */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  createSolanaRpc,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransaction,
} from "@solana/kit";
import { importJWK, SignJWT } from "jose";

const port = process.argv[2] ?? "8789";
const { jwk } = JSON.parse(readFileSync(process.argv[3] ?? ".e2e/auth.json", "utf8"));
const base = `http://127.0.0.1:${port}/api`;
const rpc = createSolanaRpc("http://127.0.0.1:8899");
const me = await generateKeyPairSigner();
const token = await new SignJWT({ sid: "e2e" })
  .setProtectedHeader({ alg: "ES256" })
  .setIssuer("privy.io")
  .setAudience("e2e_app")
  .setSubject(`did:privy:phx-fork-${me.address.slice(0, 10)}`)
  .setIssuedAt()
  .setExpirationTime("10m")
  .sign(await importJWK(jwk, "ES256"));
const call = async (path: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(j).slice(0, 600)}`);
  return j;
};
async function signSubmit(name: string, built: { id: string; transaction: string }) {
  const tx = getTransactionDecoder().decode(new Uint8Array(getBase64Encoder().encode(built.transaction)));
  const signed = await partiallySignTransaction([me.keyPair], tx);
  const { signature } = await call(`/phoenix/tx/${built.id}/submit`, { transaction: getBase64EncodedWireTransaction(signed) });
  for (let i = 0; i < 40; i++) {
    const { value } = await rpc.getSignatureStatuses([signature as never]).send();
    if (value[0]?.err) throw new Error(`${name} failed on chain: ${JSON.stringify(value[0].err)}`);
    if (value[0]?.confirmationStatus) return console.log(`ok  ${name}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${name}: not confirmed`);
}
const show = async (label: string) => {
  const { account: a, markets } = await call("/phoenix/account");
  console.log(`    ${label}: registered ${a.registered} collateral ${a.collateral.toFixed(2)} free ${a.withdrawable.toFixed(2)} ${a.positions.map((p: any) => `${p.dir} ${p.sym} ${p.size} @${p.entry.toFixed(3)}`).join(", ")}`);
  return { a, markets };
};

console.log("wallet", me.address);
execFileSync("pnpm", ["-s", "fork:fund", me.address], { stdio: "inherit", shell: true });
await call("/me", { wallet: me.address });
await show("before");
await signSubmit("sign-up", await call("/phoenix/register", {}));
const { markets } = await show("after sign-up");
// The app asks for sign-up before every trade; once the fork has the account it must answer ready.
const again = await call("/phoenix/register", {});
if (!again.ready) throw new Error(`second sign-up check should be ready: ${JSON.stringify(again).slice(0, 200)}`);
console.log("ok  second sign-up check says ready");
const px = markets.find((m: any) => m.sym === "SOL").mark;
const run = String(Date.now()).slice(-6);
await signSubmit(
  "deposit + open SOL long now",
  await call("/phoenix/orders", { idemKey: `EP-F${run}`, sym: "SOL", dir: "up", collUsd: 10, sizeUsd: 50, stop: px * 0.95, target: px * 1.08 }),
);
await show("after open");
await signSubmit("close SOL", await call("/phoenix/positions/SOL/close", {}));
await show("after close");
