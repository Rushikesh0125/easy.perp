/**
 * Phoenix Perps spike (read and simulate only; nothing is signed or sent).
 *
 *   pnpm spike            uses RPC_URL from apps/api/.dev.vars
 *
 * 1. Market parameters for SOL.
 * 2. Invite gating: is a brand-new wallet whitelisted?
 * 3. Sign-up: build the register-trader transaction through the public API and simulate it.
 * 4. Orders: simulate a resting limit buy below the market ("wait for dip") with a stop-loss
 *    attached, as an existing funded trader, with signature checks off.
 */
import { readFileSync } from "node:fs";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import {
  Direction,
  Side,
  createPhoenixClient,
} from "@ellipsis-labs/rise";
import {
  type Address,
  AccountRole,
  type Instruction,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";

const devVars = readFileSync(new URL("../../../apps/api/.dev.vars", import.meta.url), "utf8");
const RPC_URL = /^RPC_URL=(.+)$/m.exec(devVars)?.[1]?.trim();
if (!RPC_URL) throw new Error("RPC_URL missing in apps/api/.dev.vars");

const rpc = createSolanaRpc(RPC_URL);
const client = createPhoenixClient({ rpcUrl: RPC_URL, ws: false });
const SYMBOL = "SOL";

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 1);

async function simulate(label: string, feePayer: Address, ixs: readonly Instruction[]) {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 1_400_000 }), ...ixs], m),
  );
  const wire = getBase64EncodedWireTransaction(compileTransaction(msg));
  const { value } = await rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true })
    .send();
  const ok = value.err === null;
  console.log(`\n[sim] ${label}: ${ok ? "OK" : "FAILED"}  CU=${value.unitsConsumed}  bytes=${Buffer.from(wire, "base64").length}`);
  if (!ok) {
    console.log("  err:", json(value.err));
    for (const l of (value.logs ?? []).slice(-12)) console.log("  ", l);
  }
  return ok;
}

/** API register instructions come as plain JSON; convert to kit instructions. */
function fromApiIx(ix: { programId: string; data: number[]; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[] }): Instruction {
  return {
    programAddress: address(ix.programId),
    data: Uint8Array.from(ix.data),
    accounts: ix.keys.map((k) => ({
      address: address(k.pubkey),
      role: k.isSigner
        ? k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER
        : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
    })),
  };
}

async function main() {
  // 1. Market
  const market = await client.api.markets().getMarket(SYMBOL);
  console.log("== SOL market config ==\n", json(market).slice(0, 2500));
  const stats = await client.api.markets().getLatestMarketStats(SYMBOL);
  console.log("== SOL stats ==\n", json(stats).slice(0, 800));

  // 2. Invite gating for a brand-new wallet
  const fresh = await generateKeyPairSigner();
  const inv = await client.api.invite().checkWallet(fresh.address);
  console.log("\n== invite check, fresh wallet ==", json(inv));

  // Find an active trader from recent fills to act as funded fee payer / trader in simulations.
  const fills = await client.api.trades().getMarketFills(SYMBOL, { limit: 50 } as never);
  console.log("\n== recent fills sample ==", json(fills).slice(0, 600));
  // Fills don't name traders; take the first signer of user-placed order transactions.
  const rows = (fills as unknown as { data: { transactionSignature: string; instructionType: string }[] }).data;
  const sigs = [...new Set(rows.filter((r) => r.instructionType !== "UncrossCrank").map((r) => r.transactionSignature))].slice(0, 10);
  console.log("instruction types in fills:", [...new Set(rows.map((r) => r.instructionType))].join(", "));
  const candidates: string[] = [];
  for (const sig of sigs) {
    const tx = await rpc
      .getTransaction(sig as never, { maxSupportedTransactionVersion: 1, encoding: "json" } as never)
      .send()
      .catch(() => null);
    const keys = (tx as unknown as { transaction?: { message?: { accountKeys?: string[] } } })?.transaction?.message?.accountKeys;
    if (keys?.[0] && !candidates.includes(keys[0])) candidates.push(keys[0]);
  }
  console.log("candidate signers:", candidates.length);
  let trader: Address | undefined;
  for (const c of candidates) {
    const snap = await client.api.traders().getTraderStateSnapshot(c, { traderPdaIndex: 0 } as never).catch(() => null);
    const s = json(snap);
    if (snap && s.includes("collateral")) {
      const bal = await rpc.getBalance(address(c)).send();
      if (bal.value > 5_000_000n) {
        trader = address(c);
        console.log(`\nusing existing trader ${c} (SOL balance ${bal.value})`);
        console.log(" invite check:", json(await client.api.invite().checkWallet(c)));
        console.log(" snapshot:", s.slice(0, 900));
        break;
      }
    }
  }
  if (!trader) throw new Error(`no funded trader found among ${candidates.length} candidates`);

  // 3. Sign-up for a fresh wallet, fee paid by a funded account (sponsored onboarding)
  try {
    const reg = await client.api.exchange().buildRegisterIxs({ traderAuthority: fresh.address, txFeePayer: trader });
    console.log("\n== build-register-ixs ==", json({ ...reg, instructions: reg.instructions.length }));
    await simulate("register fresh trader (fee payer = other wallet)", trader, reg.instructions.map(fromApiIx));
  } catch (e) {
    console.log("\n== build-register-ixs FAILED ==", (e as Error).message);
  }

  // 4. Orders as the existing trader
  await client.exchange.ready();
  const mark = Number((stats as unknown as { markPrice?: number; mark_price?: number }).markPrice ?? (stats as never as { mark_price?: number }).mark_price ?? 0);
  const ref = mark > 0 ? mark : 100;
  const dip = (ref * 0.9).toFixed(2);
  const stop = (ref * 0.85).toFixed(2);
  console.log(`\nmark=${ref}  dip limit=${dip}  stop=${stop}`);

  const packet = await client.orderPackets.buildLimitOrderPacket({ symbol: SYMBOL, side: Side.Bid, priceUsd: dip, baseUnits: "0.1" });
  const limitIx = await client.ixs.buildPlaceLimitOrder({ authority: trader, symbol: SYMBOL, orderPacket: packet } as never);
  await simulate("resting limit buy 10% below mark", trader, [limitIx as Instruction]);
  const sponsor = candidates.map((c) => address(c)).find((c) => c !== trader);
  if (sponsor) await simulate(`same order, fee paid by another wallet (${sponsor.slice(0, 6)}...)`, sponsor, [limitIx as Instruction]);

  const stopTicks = (await client.orderPackets.buildLimitOrderPacket({ symbol: SYMBOL, side: Side.Ask, priceUsd: stop, baseUnits: "0.1" })).priceInTicks;
  const condIxs: Instruction[] = [];
  try {
    condIxs.push((await client.ixs.buildCreateConditionalOrdersAccount({ authority: trader } as never)) as Instruction);
  } catch (e) {
    console.log("createConditionalOrdersAccount build failed:", (e as Error).message);
  }
  const withSl = await client.ixs.buildPlaceLimitOrderWithConditionals({
    authority: trader,
    symbol: SYMBOL,
    orderPacket: { __kind: "Limit", ...packet },
    lessTriggerOrder: { triggerDirection: Direction.LessThan, tradeSide: Side.Ask, triggerPrice: stopTicks },
  } as never);
  const ok = await simulate("limit buy + stop-loss (with conditional account create)", trader, [...condIxs, withSl as Instruction]);
  if (!ok) await simulate("limit buy + stop-loss (account already exists)", trader, [withSl as Instruction]);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
