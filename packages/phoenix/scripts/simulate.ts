/**
 * Simulates every adapter transaction on mainnet as a real Phoenix trader, with signature checks off.
 * Nothing is signed or sent.   pnpm --filter @easyperp/phoenix simulate [traderAuthority]
 */
import { readFileSync } from "node:fs";
import {
  type Address,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import { buildCancel, buildClose, buildOpen, buildRegister, buildWithdraw, readAccount, readMarkets } from "../src";

const devVars = readFileSync(new URL("../../../apps/api/.dev.vars", import.meta.url), "utf8");
const RPC = /^RPC_URL=(.+)$/m.exec(devVars)?.[1]?.trim()!;
const rpc = createSolanaRpc(RPC);
const TRADER = process.argv[2] ?? "D4oyhJpW2FiGazJf1VcFmDGpB7U4XS5LFmoCuoZDyevJ";

const MARKETS_OK = new Set(["SOL", "ETH", "BTC"]);
let failures = 0;
async function sim(label: string, payer: Address, ixs: readonly Instruction[], cu: number) {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: cu }), ...ixs], m),
  );
  const wire = getBase64EncodedWireTransaction(compileTransaction(msg));
  const { value } = await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }).send();
  const ok = value.err === null;
  if (!ok) failures++;
  console.log(`[sim] ${label}: ${ok ? "OK" : "FAILED"}  CU=${value.unitsConsumed}/${cu}  bytes=${Buffer.from(wire, "base64").length}`);
  if (!ok) for (const l of (value.logs ?? []).filter((l) => /log:|failed|error/i.test(l)).slice(-8)) console.log("   ", l);
}

const acct = await readAccount(RPC, TRADER);
console.log("account:", JSON.stringify({ ...acct, positions: acct.positions.slice(0, 3) }, null, 1).slice(0, 1500));
const mk = await readMarkets(RPC);
console.log("markets:", JSON.stringify(mk));
const sol = mk.find((m) => m.sym === "SOL")!;
const me = address(TRADER);

const long = await buildOpen(RPC, {
  authority: TRADER, sym: "SOL", dir: "up", sizeUsd: 20, depositUsd: 0, price: sol.mark, entryMode: "now",
  slippage: 0.01, stop: sol.mark * 0.95, target: sol.mark * 1.08,
});
await sim("open long now + exit/target", me, long.instructions, long.cu);
// On Phoenix a market holds one net position, so test the short where the trader is flat or already short.
const shortSym = (["SOL", "ETH", "BTC"] as const).find((s) => !acct.positions.some((p) => p.sym === s && p.dir === "up"));
if (shortSym) {
  const px = mk.find((m) => m.sym === shortSym)!.mark;
  const short = await buildOpen(RPC, {
    authority: TRADER, sym: shortSym, dir: "down", sizeUsd: 20, depositUsd: 0, price: px, entryMode: "now",
    slippage: 0.01, stop: px * 1.05, target: px * 0.92,
  });
  await sim(`open short ${shortSym} now + exit/target`, me, short.instructions, short.cu);
}
const dip = await buildOpen(RPC, {
  authority: TRADER, sym: "SOL", dir: "up", sizeUsd: 20, depositUsd: 0, price: sol.mark * 0.95, entryMode: "dip",
  stop: sol.mark * 0.9, target: sol.mark * 1.05,
});
await sim("dip entry (resting) + exit/target", me, dip.instructions, dip.cu);
const withDeposit = await buildOpen(RPC, {
  authority: TRADER, sym: "SOL", dir: "up", sizeUsd: 20, depositUsd: 5, price: sol.mark, entryMode: "now",
  slippage: 0.01, stop: sol.mark * 0.95, target: sol.mark * 1.08,
});
const usdc = await rpc
  .getTokenAccountsByOwner(me, { mint: address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v") }, { encoding: "jsonParsed" })
  .send();
console.log("wallet USDC accounts:", usdc.value.map((a: any) => a.account.data.parsed.info.tokenAmount.uiAmount));
await sim("deposit $5 + open long now (needs wallet USDC)", me, withDeposit.instructions, withDeposit.cu);

const pos = acct.positions.find((p) => MARKETS_OK.has(p.sym));
if (pos) {
  const px = mk.find((m) => m.sym === pos.sym)!.mark;
  const cl = await buildClose(RPC, { authority: TRADER, sym: pos.sym, dir: pos.dir, size: pos.size, price: px, slippage: 0.02 });
  await sim(`close ${pos.sym} ${pos.dir} ${pos.size}`, me, cl.instructions, cl.cu);
} else console.log("no SOL/ETH/BTC position to test close");
const cancel = await buildCancel(RPC, { authority: TRADER, sym: "SOL" });
await sim("cancel resting SOL orders", me, cancel.instructions, cancel.cu);
const wd = await buildWithdraw(RPC, { authority: TRADER, usd: 1 });
await sim("withdraw $1", me, wd.instructions, wd.cu);

const reg = await buildRegister(RPC, "11111111111111111111111111111112");
console.log("register needed for a new wallet:", reg.needed, "instructions:", reg.instructions.length);

console.log(failures ? `\n${failures} simulation(s) failed` : "\nall simulations passed");
