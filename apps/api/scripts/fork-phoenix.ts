/* Phoenix on a LOCAL MAINNET FORK, end to end with a throwaway wallet: sign up (no onboarder co-sign; surfpool must run
   with --skip-signature-verification), deposit + open SOL long now with exit/target, read the account from the chain,
   close, withdraw. Sends real transactions, but only to the fork. Never point it at mainnet.
   Usage: tsx scripts/fork-phoenix.ts   (needs surfpool on :8899; funds the wallet with `fork-keeper.ts fund`) */
import { execFileSync } from "node:child_process";
import { buildClose, buildOpen, buildRegister, buildWithdraw, readAccountOnchain, readMarkets } from "@easyperp/phoenix";
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  type Instruction,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";

const RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(RPC)) throw new Error("fork RPC only");
const rpc = createSolanaRpc(RPC);
const me = await generateKeyPairSigner();
console.log("wallet", me.address);
execFileSync("pnpm", ["-s", "fork:fund", me.address], { stdio: "inherit", shell: true });

async function send(name: string, ixs: Instruction[], cu: number) {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(me.address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: cu }), ...ixs], m),
  );
  const tx = await partiallySignTransaction([me.keyPair], compileTransaction(msg));
  const sig = await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64" }).send();
  for (let i = 0; i < 30; i++) {
    const { value } = await rpc.getSignatureStatuses([sig]).send();
    if (value[0]?.err) throw new Error(`${name} failed: ${JSON.stringify(value[0].err)}`);
    if (value[0]?.confirmationStatus) return console.log(`ok  ${name}  ${sig.slice(0, 16)}…`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${name}: not confirmed`);
}
const show = async (label: string) => {
  const a = await readAccountOnchain(RPC, me.address, await readMarkets(RPC));
  console.log(`    ${label}: registered ${a.registered} collateral ${a.collateral.toFixed(2)} free ${a.withdrawable.toFixed(2)} ${a.positions.map((p) => `${p.dir} ${p.sym} ${p.size} @${p.entry.toFixed(3)}`).join(", ")}`);
  return a;
};

await show("before");
const reg = await buildRegister(RPC, me.address);
await send("sign-up", reg.instructions, 100_000);
await show("after sign-up");
const sol = (await readMarkets(RPC)).find((m) => m.sym === "SOL")!;
console.log(`    SOL mark (Phoenix live API) ${sol.mark}`);
const open = await buildOpen(RPC, {
  authority: me.address, sym: "SOL", dir: "up", sizeUsd: 50, depositUsd: 10, price: sol.mark, entryMode: "now",
  slippage: 0.01, stop: sol.mark * 0.95, target: sol.mark * 1.08,
});
await send("deposit $10 + open SOL long $50", open.instructions, open.cu);
const a = await show("after open");
const p = a.positions.find((x) => x.sym === "SOL")!;
const close = await buildClose(RPC, { authority: me.address, sym: "SOL", dir: p.dir, size: p.size, price: sol.mark, slippage: 0.02 });
await send("close SOL", close.instructions, close.cu);
const b = await show("after close");
const wd = await buildWithdraw(RPC, { authority: me.address, usd: Math.floor(b.withdrawable * 100) / 100 });
await send("withdraw", wd.instructions, wd.cu);
await show("after withdraw");
