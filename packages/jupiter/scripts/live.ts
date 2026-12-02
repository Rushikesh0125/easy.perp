/* Phase 0 live round trip: REAL MONEY ON MAINNET. Run it yourself; it is never run automatically.
   Opens a small SOL short with USDC collateral, attaches a take-profit and a stop-loss, waits, then closes.

   pnpm --filter @easyperp/jupiter live -- --keypair C:/path/to/test-wallet.json            (dry run: simulate only)
   pnpm --filter @easyperp/jupiter live -- --keypair C:/path/to/test-wallet.json --send     (sends 4 transactions)

   Needs: RPC_URL (private endpoint recommended), a throwaway wallet with ~$15 USDC and ~0.02 SOL. */
import { readFileSync } from "node:fs";
import {
  type Address,
  createKeyPairSignerFromBytes,
  getSignatureFromTransaction,
  type Instruction,
  sendAndConfirmTransactionFactory,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { createSolanaRpcSubscriptions } from "@solana/kit";
import { CUSTODY } from "../src/constants";
import { fetchAllCustody, fetchMaybePosition, fetchMaybePositionRequest, Side } from "../src/generated";
import { positionPda } from "../src/pda";
import { closeMarketRequest, openMarketRequest, triggerCloseRequest } from "../src/requests";
import { makeRpc, rpcUrl } from "../src/rpc";
import { buildMessage, simulate } from "../src/tx";

const args = process.argv.slice(2);
const kpPath = args[args.indexOf("--keypair") + 1];
const SEND = args.includes("--send");
if (!kpPath || args.indexOf("--keypair") < 0) throw new Error("pass --keypair <path to a test wallet json>");

const COLLATERAL_USDC = 10; // Jupiter minimum is $10
const SIZE_USD = 30; // 3x
const rpc = makeRpc();
const subs = createSolanaRpcSubscriptions(rpcUrl().replace(/^http/, "ws"));
const owner = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(kpPath, "utf8"))));
const [sol, usdc] = await fetchAllCustody(rpc, [CUSTODY.SOL, CUSTODY.USDC]);
const SOL = { address: sol!.address, data: sol!.data }, USDC = { address: usdc!.address, data: usdc!.data };
const price = Number((await fetch(`https://lite-api.jup.ag/price/v3?ids=${SOL.data.mint}`).then((r) => r.json()))[SOL.data.mint].usdPrice);
console.log(`${SEND ? "LIVE" : "DRY RUN"} · wallet ${owner.address} · SOL $${price}`);

const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions: subs });
async function run(name: string, ixs: Instruction[]) {
  const sim = await simulate(rpc, ixs, { feePayer: owner });
  if (sim.err) throw new Error(`${name} simulation failed: ${JSON.stringify(sim.err)}\n${(sim.logs ?? []).slice(-6).join("\n")}`);
  console.log(`  simulated ${name}: ${sim.unitsConsumed} CU`);
  if (!SEND) return null;
  const msg = await buildMessage(rpc, ixs, { feePayer: owner, computeUnitLimit: Number(sim.unitsConsumed ?? 200_000n) + 50_000 });
  const tx = await signTransactionMessageWithSigners(msg);
  await sendAndConfirm(tx as Parameters<typeof sendAndConfirm>[0], { commitment: "confirmed" });
  const sig = getSignatureFromTransaction(tx);
  console.log(`  sent ${name}: https://solscan.io/tx/${sig}`);
  return sig;
}
async function waitExecuted(req: Address, label: string) {
  const t0 = Date.now();
  for (;;) {
    const r = await fetchMaybePositionRequest(rpc, req);
    if (!r.exists) return console.log(`  ${label}: keeper executed in ${((Date.now() - t0) / 1000).toFixed(1)}s (request closed)`);
    if (Date.now() - t0 > 60_000) throw new Error(`${label}: not executed after 60s`);
    await new Promise((res) => setTimeout(res, 1500));
  }
}

// 1. open short
const open = await openMarketRequest({
  owner, custody: SOL, collateralCustody: USDC, side: "short", inputMint: USDC.data.mint,
  collateralTokenDelta: BigInt(COLLATERAL_USDC * 1e6), sizeUsd: SIZE_USD, priceSlippageUsd: price * 0.99,
});
await run("open short", open.instructions);
if (SEND) await waitExecuted(open.positionRequest, "open");
const posAddr = await positionPda(owner.address, SOL.address, USDC.address, Side.Short);
const pos = await fetchMaybePosition(rpc, posAddr);
if (SEND && !pos.exists) throw new Error("position not found after open");
if (pos.exists) console.log(`  position ${posAddr}: size $${Number(pos.data.sizeUsd) / 1e6}, entry $${Number(pos.data.price) / 1e6}, collateral $${Number(pos.data.collateralUsd) / 1e6}`);

if (!SEND) {
  console.log("Dry run done (TP/SL/close need an open position; rerun with --send).");
  process.exit(0);
}
const ref = { address: posAddr, owner, custody: SOL, collateralCustody: USDC };
// 2. take-profit 3% below (short) and stop-loss 3% above
const tp = await triggerCloseRequest({ ...ref, desiredMint: USDC.data.mint, triggerPriceUsd: price * 0.97, triggerAbove: false });
await run("take-profit", tp.instructions);
const sl = await triggerCloseRequest({ ...ref, desiredMint: USDC.data.mint, triggerPriceUsd: price * 1.03, triggerAbove: true });
await run("stop-loss", sl.instructions);
console.log("  holding 20s…");
await new Promise((res) => setTimeout(res, 20_000));
// 3. close
const before = await fetchMaybePosition(rpc, posAddr);
const close = await closeMarketRequest({ ...ref, desiredMint: USDC.data.mint, priceSlippageUsd: price * 1.01 });
await run("close", close.instructions);
await waitExecuted(close.positionRequest, "close");
const after = await fetchMaybePosition(rpc, posAddr);
if (before.exists && after.exists)
  console.log(`  closed: realised PnL $${(Number(after.data.realisedPnlUsd) / 1e6).toFixed(4)} (includes fees + borrow), size now $${Number(after.data.sizeUsd) / 1e6}`);
console.log("Check the TP/SL request accounts were cleaned up, and note timings in packages/jupiter/NOTES.md.");
process.exit(0);
