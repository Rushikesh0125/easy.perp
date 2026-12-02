/* High-level trade builders used by the API: turn an easy.perp trade (USD amounts, prices) into unsigned
   Jupiter Perps transactions the user's wallet signs. All payments are in USDC; longs swap USDC into the asset
   inside the request (needs a minimum-out from a Jupiter swap quote). */
import {
  type Address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  fetchEncodedAccount,
  getBase64EncodedWireTransaction,
  type Instruction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { CUSTODY, type CustodySym, MARKET_MINTS, MARKETS, type MarketSym } from "./constants";
import { fetchAllCustody, getPositionDecoder, getPositionSize, type Position, Side } from "./generated";
import { positionPda } from "./pda";
import { type CustodyRef, closeMarketRequest, openMarketRequest, triggerCloseRequest } from "./requests";
import type { Rpc } from "./rpc";

export type Dir = "up" | "down";
export interface Venue {
  custodies: Record<CustodySym, CustodyRef>;
  usdcMint: Address;
}

export async function loadVenue(rpc: Rpc): Promise<Venue> {
  const syms = Object.keys(CUSTODY) as CustodySym[];
  const list = await fetchAllCustody(
    rpc,
    syms.map((s) => CUSTODY[s]),
  );
  const custodies = Object.fromEntries(
    syms.map((s, i) => [s, { address: list[i]!.address, data: list[i]!.data }]),
  ) as Venue["custodies"];
  return { custodies, usdcMint: custodies.USDC.data.mint };
}

/** USD prices for the markets from Jupiter's price API (no RPC needed). */
export async function fetchMarketPrices(fetcher: typeof fetch = fetch): Promise<Record<MarketSym, number>> {
  const mints = MARKETS.map((s) => MARKET_MINTS[s]);
  const j = (await (await fetcher(`https://lite-api.jup.ag/price/v3?ids=${mints.join(",")}`)).json()) as Record<
    string,
    { usdPrice: number }
  >;
  return Object.fromEntries(MARKETS.map((s, i) => [s, Number(j[mints[i]!]?.usdPrice ?? 0)])) as Record<MarketSym, number>;
}
/** @deprecated use fetchMarketPrices; kept for scripts. */
export const livePrices = (_v: Venue, fetcher: typeof fetch = fetch) => fetchMarketPrices(fetcher);

/** Minimum output for swapping `amount` of inputMint into outputMint, from a Jupiter swap quote. */
export async function swapMinOut(
  inputMint: Address,
  outputMint: Address,
  amount: bigint,
  slippageBps = 100,
  fetcher: typeof fetch = fetch,
) {
  const u = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}`;
  const q = (await (await fetcher(u)).json()) as { otherAmountThreshold?: string; error?: string };
  if (!q.otherAmountThreshold) throw new Error(`swap quote failed: ${q.error ?? "no route"}`);
  return BigInt(q.otherAmountThreshold);
}

export const sideOf = (dir: Dir) => (dir === "up" ? Side.Long : Side.Short);
/** Long collateral is the asset itself; short collateral is USDC. */
export const collateralSym = (sym: MarketSym, dir: Dir): CustodySym => (dir === "up" ? sym : "USDC");

export async function positionAddress(v: Venue, owner: Address, sym: MarketSym, dir: Dir) {
  return positionPda(
    owner,
    v.custodies[sym].address,
    v.custodies[collateralSym(sym, dir)].address,
    sideOf(dir) as Side.Long | Side.Short,
  );
}

export interface OpenTrade {
  owner: Address;
  sym: MarketSym;
  dir: Dir;
  collUsd: number;
  sizeUsd: number;
  /** Current market price, for the slippage limit. */
  price: number;
  /** Max price move accepted on fill (fraction). */
  slippage?: number;
  /** Injected for tests. */
  minOut?: bigint;
}

export async function buildOpen(v: Venue, t: OpenTrade, fetcher: typeof fetch = fetch) {
  const owner = createNoopSigner(t.owner);
  const slip = t.slippage ?? 0.01;
  const collateralTokenDelta = BigInt(Math.round(t.collUsd * 1e6));
  const coll = collateralSym(t.sym, t.dir);
  const jupiterMinimumOut =
    coll === "USDC"
      ? null
      : (t.minOut ?? (await swapMinOut(v.usdcMint, v.custodies[coll].data.mint, collateralTokenDelta, 100, fetcher)));
  return openMarketRequest({
    owner,
    custody: v.custodies[t.sym],
    collateralCustody: v.custodies[coll],
    side: t.dir === "up" ? "long" : "short",
    inputMint: v.usdcMint,
    collateralTokenDelta,
    sizeUsd: t.sizeUsd,
    priceSlippageUsd: t.price * (t.dir === "up" ? 1 + slip : 1 - slip),
    jupiterMinimumOut,
  });
}

export interface PositionTarget {
  owner: Address;
  sym: MarketSym;
  dir: Dir;
}
const refOf = async (v: Venue, p: PositionTarget) => ({
  address: await positionAddress(v, p.owner, p.sym, p.dir),
  owner: createNoopSigner(p.owner),
  custody: v.custodies[p.sym],
  collateralCustody: v.custodies[collateralSym(p.sym, p.dir)],
});
/** Longs get the asset back (no swap needed); shorts get USDC. */
const payoutMint = (v: Venue, p: PositionTarget) => (p.dir === "up" ? v.custodies[p.sym].data.mint : v.usdcMint);

/** Planned exit (stop-loss) and target (take-profit) as two on-chain trigger requests in one transaction. */
/** Planned exit (stop-loss) plus one take-profit per target. Extra targets close an equal share each
 *  (`partialSizeUsd`); the final target closes whatever is left. */
export async function buildProtect(
  v: Venue,
  p: PositionTarget & { stop: number; target: number; extraTargets?: number[]; partialSizeUsd?: number },
) {
  const ref = await refOf(v, p);
  const long = p.dir === "up";
  const desiredMint = payoutMint(v, p);
  const reqs = [];
  for (const t of p.extraTargets ?? [])
    reqs.push(
      await triggerCloseRequest({ ...ref, desiredMint, triggerPriceUsd: t, triggerAbove: long, sizeUsd: p.partialSizeUsd }),
    );
  reqs.push(await triggerCloseRequest({ ...ref, desiredMint, triggerPriceUsd: p.target, triggerAbove: long }));
  reqs.push(await triggerCloseRequest({ ...ref, desiredMint, triggerPriceUsd: p.stop, triggerAbove: !long }));
  return { instructions: reqs.flatMap((r) => r.instructions), requests: reqs.map((r) => r.positionRequest) };
}

export async function buildClose(v: Venue, p: PositionTarget & { price: number; slippage?: number }) {
  const ref = await refOf(v, p);
  const slip = p.slippage ?? 0.01;
  return closeMarketRequest({
    ...ref,
    desiredMint: payoutMint(v, p),
    priceSlippageUsd: p.price * (p.dir === "up" ? 1 - slip : 1 + slip),
  });
}

/** Unsigned v0 wire transaction (base64) for the wallet to sign. Fee payer is the sponsor when given. */
export async function toWire(rpc: Rpc, ixs: Instruction[], feePayer: Address, cuLimit = 300_000) {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          getSetComputeUnitLimitInstruction({ units: cuLimit }),
          getSetComputeUnitPriceInstruction({ microLamports: 50_000n }),
          ...ixs,
        ],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}

/** Position account (live accounts are longer than the IDL; decode the known prefix). */
export async function readPosition(rpc: Rpc, address: Address): Promise<Position | null> {
  const a = await fetchEncodedAccount(rpc, address);
  if (!a.exists) return null;
  return getPositionDecoder().decode(a.data.slice(0, getPositionSize()));
}

/** A PositionRequest account is closed by the keeper once executed (or cancelled). */
export async function requestPending(rpc: Rpc, address: Address) {
  return (await fetchEncodedAccount(rpc, address)).exists;
}

export const usd6 = (v: bigint) => Number(v) / 1e6;
