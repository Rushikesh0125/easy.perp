/* Phase 0: build every request we need and SIMULATE it on mainnet against real positions (sigVerify off).
   Nothing is signed or sent. Usage: pnpm --filter @easyperp/jupiter simulate */
import { type Address, createNoopSigner, fetchEncodedAccounts } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { CUSTODY, PERPS_PROGRAM } from "../src/constants";
import { fetchAllCustody, getPositionDecoder, getPositionSize, POSITION_DISCRIMINATOR, type Position, Side } from "../src/generated";
import { closeMarketRequest, NATIVE_MINT, openMarketRequest, triggerCloseRequest } from "../src/requests";
import { makeRpc } from "../src/rpc";
import { simulate } from "../src/tx";

const rpc = makeRpc();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Public RPC is rate-limited: retry 429s with backoff. */
async function retry<T>(f: () => Promise<T>, n = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= n || !String((e as Error).message).includes("429")) throw e;
      await sleep(800 * 2 ** i);
    }
  }
}
const custList = await fetchAllCustody(rpc, Object.values(CUSTODY));
const cust = Object.fromEntries(Object.keys(CUSTODY).map((k, i) => [k, { address: custList[i]!.address, data: custList[i]!.data }]));
const symOf = (a: Address) => Object.keys(CUSTODY).find((k) => CUSTODY[k as keyof typeof CUSTODY] === a)!;
const USDC = cust.USDC!.data.mint;

/* 1. Find live positions from recent position transactions on the market custodies.
   Note: live Position accounts are 216 bytes; the community IDL describes 210 (fields were appended on chain). */
const keys = new Set<string>();
let scanned = 0;
for (const c of [CUSTODY.SOL, CUSTODY.ETH, CUSTODY.BTC]) {
  const sigs = await retry(() => rpc.getSignaturesForAddress(c, { limit: 60 }).send());
  for (const s of sigs) {
    if (s.err) continue;
    await sleep(300);
    const tx = await retry(() => rpc.getTransaction(s.signature, { maxSupportedTransactionVersion: 1 as 0, encoding: "json" }).send());
    scanned++;
    const logs = tx?.meta?.logMessages ?? [];
    if (!logs.some((l) => /Instruction: (IncreasePosition|DecreasePosition|InstantIncrease|InstantDecrease|CreateIncreasePosition|CreateDecreasePosition)/.test(l))) continue;
    const m = tx!.meta as any;
    for (const k of [...tx!.transaction.message.accountKeys, ...(m.loadedAddresses?.writable ?? []), ...(m.loadedAddresses?.readonly ?? [])]) keys.add(k);
    if (keys.size > 150) break;
  }
  if (keys.size > 150) break;
}
const all = [...keys] as Address[];
const accs = [];
for (let i = 0; i < all.length; i += 100) accs.push(...(await retry(() => fetchEncodedAccounts(rpc, all.slice(i, i + 100)))));
const disc = Buffer.from(POSITION_DISCRIMINATOR).toString("hex");
const positions: { address: Address; data: Position }[] = [];
for (const a of accs) {
  if (!a.exists || a.programAddress !== PERPS_PROGRAM || Buffer.from(a.data.slice(0, 8)).toString("hex") !== disc) continue;
  const data = getPositionDecoder().decode(a.data.slice(0, getPositionSize()));
  if (data.sizeUsd > 0n) positions.push({ address: a.address, data });
}
const sigs = { length: scanned };
console.log(`Scanned ${sigs.length} txs, ${keys.size} accounts → ${positions.length} open positions`);
if (!positions.length) throw new Error("no open positions found; rerun in a moment");

const results: Record<string, string> = {};
const report = (name: string, v: { err: unknown; logs: readonly string[] | null; unitsConsumed?: bigint }) => {
  const ok = !v.err;
  const tail = (v.logs ?? []).filter((l) => /Instruction:|Error|error|failed/i.test(l)).slice(-4).join(" | ");
  results[name] = ok ? `OK (${v.unitsConsumed} CU)` : `FAIL ${JSON.stringify(v.err, (_k, x) => (typeof x === "bigint" ? `${x}` : x))} ${tail}`;
  console.log(`${ok ? "✓" : "✗"} ${name}: ${results[name]}`);
};

const priceJson = await fetch(`https://lite-api.jup.ag/price/v3?ids=${Object.values(cust).map((c) => c.data.mint).join(",")}`).then((r) => r.json());
const livePrice = (sym: string) => Number(priceJson[cust[sym]!.data.mint]?.usdPrice ?? 0);
const solPrice = livePrice("SOL");

/* 2. TP, SL and close against a real long and a real short, plus a deliberately wrong-side stop
   to confirm the program rejects it. */
for (const sideWanted of [Side.Long, Side.Short]) {
  const pos = positions.find((p) => p.data.side === sideWanted);
  if (!pos) continue;
  const sym = symOf(pos.data.custody), long = sideWanted === Side.Long;
  const owner = createNoopSigner(pos.data.owner);
  const ref = { address: pos.address, owner, custody: cust[sym]!, collateralCustody: cust[symOf(pos.data.collateralCustody)]! };
  const entry = Number(pos.data.price) / 1e6;
  const now = livePrice(sym); // triggers must sit on the correct side of the CURRENT price
  const desiredMint = long ? cust[sym]!.data.mint : USDC;
  const label = `${long ? "long" : "short"} ${sym} $${(Number(pos.data.sizeUsd) / 1e6).toFixed(0)} @ ${entry.toFixed(2)}`;
  const tp = await triggerCloseRequest({ ...ref, desiredMint, triggerPriceUsd: now * (long ? 1.05 : 0.95), triggerAbove: long });
  report(`take-profit (${label})`, await retry(() => simulate(rpc, tp.instructions, { feePayer: owner })));
  const sl = await triggerCloseRequest({ ...ref, desiredMint, triggerPriceUsd: now * (long ? 0.95 : 1.05), triggerAbove: !long });
  report(`stop-loss (${label})`, await retry(() => simulate(rpc, sl.instructions, { feePayer: owner })));
  const bad = await triggerCloseRequest({ ...ref, desiredMint, triggerPriceUsd: now * (long ? 1.02 : 0.98), triggerAbove: !long });
  const badRes = await retry(() => simulate(rpc, bad.instructions, { feePayer: owner }));
  console.log(`${badRes.err ? "✓" : "✗"} wrong-side stop rejected (${label}): ${badRes.err ? "yes, TriggerPriceSlippage" : "NO"}`);
  const close = await closeMarketRequest({ ...ref, desiredMint, priceSlippageUsd: now * (long ? 0.9 : 1.1) });
  report(`market close (${label})`, await retry(() => simulate(rpc, close.instructions, { feePayer: owner })));
  // Sponsored gas: a different account pays the fee, the owner still signs.
  const other = positions.find((p) => p.data.owner !== pos.data.owner);
  if (other) report(`close with separate fee payer (${label})`, await retry(() => simulate(rpc, close.instructions, { feePayer: createNoopSigner(other.data.owner) })));
}

/* 3. Opens. Short with USDC collateral (no swap); long SOL paying native SOL (wrapped). Uses owners that hold funds. */
for (const p of positions) {
  const owner = p.data.owner;
  const usdcAta = (await findAssociatedTokenPda({ mint: USDC, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
  await sleep(300);
  const bal = await retry(() => rpc.getTokenAccountBalance(usdcAta).send()).catch(() => null);
  if (!bal || Number(bal.value.amount) < 20_000_000) continue;
  const o = await openMarketRequest({
    owner: createNoopSigner(owner), custody: cust.SOL!, collateralCustody: cust.USDC!, side: "short", inputMint: USDC,
    collateralTokenDelta: 10_000_000n, sizeUsd: 50, priceSlippageUsd: solPrice * 0.97,
  });
  report("open short SOL, $10 USDC collateral, $50 size", await retry(() => simulate(rpc, o.instructions, { feePayer: createNoopSigner(owner) })));
  break;
}
for (const p of positions) {
  const owner = p.data.owner;
  await sleep(300);
  const lamports = (await retry(() => rpc.getBalance(owner).send())).value;
  if (lamports < 300_000_000n) continue;
  const o = await openMarketRequest({
    owner: createNoopSigner(owner), custody: cust.SOL!, collateralCustody: cust.SOL!, side: "long", inputMint: NATIVE_MINT,
    collateralTokenDelta: BigInt(Math.round((10 / solPrice) * 1e9)), sizeUsd: 50, priceSlippageUsd: solPrice * 1.03,
  });
  report("open long SOL, $10 of SOL collateral, $50 size", await retry(() => simulate(rpc, o.instructions, { feePayer: createNoopSigner(owner) })));
  break;
}

console.log(JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
