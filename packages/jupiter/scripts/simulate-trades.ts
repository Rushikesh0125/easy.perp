/* Phase 5: simulate the API's trade builders on mainnet (sigVerify off; nothing is signed or sent).
   Opens are simulated for a real owner holding USDC; protect/close against that owner's real positions. */
import { type Address, createSolanaRpc, fetchEncodedAccounts, getBase64EncodedWireTransaction } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { CUSTODY, MARKETS, type MarketSym, PERPS_PROGRAM } from "../src/constants";
import { getPositionDecoder, getPositionSize, POSITION_DISCRIMINATOR, type Position, Side } from "../src/generated";
import { rpcUrl } from "../src/rpc";
import { buildClose, buildOpen, buildProtect, type Dir, livePrices, loadVenue, toWire } from "../src/trade";

const rpc = createSolanaRpc(rpcUrl());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
const v = await loadVenue(rpc);
const px = await livePrices(v);
console.log("prices", JSON.stringify(px));
const symOf = (a: Address) => (Object.keys(CUSTODY) as (keyof typeof CUSTODY)[]).find((k) => CUSTODY[k] === a)!;

/* real positions from recent position txs (same approach as simulate.ts) */
const keys = new Set<string>();
for (const c of [CUSTODY.SOL, CUSTODY.ETH, CUSTODY.BTC]) {
  const sigs = await retry(() => rpc.getSignaturesForAddress(c, { limit: 50 }).send());
  for (const s of sigs) {
    if (s.err) continue;
    await sleep(300);
    const tx = await retry(() => rpc.getTransaction(s.signature, { maxSupportedTransactionVersion: 1 as 0, encoding: "json" }).send());
    if (!(tx?.meta?.logMessages ?? []).some((l) => /Instruction: (IncreasePosition|DecreasePosition|Instant|CreateIncrease|CreateDecrease)/.test(l))) continue;
    const m = tx!.meta as any;
    for (const k of [...tx!.transaction.message.accountKeys, ...(m.loadedAddresses?.writable ?? []), ...(m.loadedAddresses?.readonly ?? [])]) keys.add(k);
    if (keys.size > 120) break;
  }
}
const all = [...keys] as Address[];
const accs = [];
for (let i = 0; i < all.length; i += 100) accs.push(...(await retry(() => fetchEncodedAccounts(rpc, all.slice(i, i + 100)))));
const disc = Buffer.from(POSITION_DISCRIMINATOR).toString("hex");
const positions: { address: Address; data: Position }[] = [];
for (const a of accs)
  if (a.exists && a.programAddress === PERPS_PROGRAM && Buffer.from(a.data.slice(0, 8)).toString("hex") === disc) {
    const data = getPositionDecoder().decode(a.data.slice(0, getPositionSize()));
    if (data.sizeUsd > 0n) positions.push({ address: a.address, data });
  }
console.log(`${positions.length} open positions found`);

const results: string[] = [];
async function sim(name: string, wire: string) {
  const r = await retry(() => rpc.simulateTransaction(wire as any, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }).send());
  const tail = (r.value.logs ?? []).filter((l) => /Error|failed/i.test(l)).slice(-2).join(" | ");
  const line = `${r.value.err ? "✗" : "✓"} ${name}${r.value.err ? `: ${JSON.stringify(r.value.err)} ${tail}` : ` (${r.value.unitsConsumed} CU)`}`;
  console.log(line);
  results.push(line);
}

/* opens, paid in USDC, by an owner holding >= $25 USDC */
let funded: Address | null = null;
for (const p of positions) {
  const ataAddr = (await findAssociatedTokenPda({ mint: v.usdcMint, owner: p.data.owner, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
  await sleep(250);
  const b = await retry(() => rpc.getTokenAccountBalance(ataAddr).send()).catch(() => null);
  if (b && Number(b.value.amount) >= 25_000_000) {
    funded = p.data.owner;
    break;
  }
}
if (!funded) console.log("no USDC-funded owner found among scanned positions; skipping opens");
else
  for (const sym of MARKETS)
    for (const dir of ["up", "down"] as Dir[]) {
      const o = await buildOpen(v, { owner: funded, sym, dir, collUsd: 12, sizeUsd: 36, price: px[sym] });
      await sim(`open ${dir === "up" ? "long" : "short"} ${sym}, $12 USDC, $36 size`, await toWire(rpc, o.instructions, funded));
    }

/* protect + close on real positions (one per market/side seen) */
const seen = new Set<string>();
for (const p of positions) {
  const sym = symOf(p.data.custody) as MarketSym;
  const dir: Dir = p.data.side === Side.Long ? "up" : "down";
  if (!MARKETS.includes(sym) || seen.has(sym + dir)) continue;
  // our builders derive the position from (owner, market, side) with our collateral convention; skip others
  if (symOf(p.data.collateralCustody) !== (dir === "up" ? sym : "USDC")) continue;
  seen.add(sym + dir);
  const now = px[sym];
  const prot = await buildProtect(v, { owner: p.data.owner, sym, dir, stop: now * (dir === "up" ? 0.96 : 1.04), target: now * (dir === "up" ? 1.06 : 0.94) });
  await sim(`protect TP+SL ${dir === "up" ? "long" : "short"} ${sym}`, await toWire(rpc, prot.instructions, p.data.owner));
  // Two extra targets, each closing a third, plus the final target and the exit (4 trigger requests).
  const k = dir === "up" ? 1 : -1;
  const multi = await buildProtect(v, {
    owner: p.data.owner, sym, dir, stop: now * (1 - 0.04 * k), target: now * (1 + 0.06 * k),
    extraTargets: [now * (1 + 0.02 * k), now * (1 + 0.04 * k)], partialSizeUsd: Number(p.data.sizeUsd) / 1e6 / 3,
  });
  await sim(`protect 3 targets + exit ${dir === "up" ? "long" : "short"} ${sym}`, await toWire(rpc, multi.instructions, p.data.owner, 1_000_000));
  const cl = await buildClose(v, { owner: p.data.owner, sym, dir, price: now });
  await sim(`close ${dir === "up" ? "long" : "short"} ${sym}`, await toWire(rpc, cl.instructions, p.data.owner));
}
console.log(`${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);
void getBase64EncodedWireTransaction;
