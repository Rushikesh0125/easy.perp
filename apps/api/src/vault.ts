/* Funding vault (Phase 1) integration. Off unless VAULT_ENABLED=1 (the program must be deployed first).
   - Opens: a collect_fee instruction goes into the trader's own open transaction, keyed by the Jupiter request.
   - Closes: if the position has active coverage, the trader's close transaction checkpoints it first (only the
     trader may checkpoint inside the 24h window, so their own close records exactly when coverage ended).
   - Crank: register coverage after the fill, checkpoint + settle after 24h or once the position closed, refund the
     fee if the order never filled. Every crank instruction is permissionless and verified on chain, so signing with
     the existing fee-payer key gives that key no power over vault funds; it only pays (refundable) rent and fees. */
import { type MarketSym, readPosition } from "@easyperp/jupiter";
import {
  COVER_WINDOW_SEC,
  checkpointForCloseIx,
  checkpointIx,
  collectFeeIx,
  coverageAddress,
  FEE_RECEIPT_TTL_SEC,
  feeFor,
  fetchMaybeFeeReceipt,
  fetchMaybeJupCoverage,
  fetchMaybeMarket,
  fetchVault,
  findVaultPda,
  marketAddress,
  receiptAddress,
  refundIx,
  registerIx,
  settleIx,
} from "@easyperp/vault";
import {
  type Address,
  address,
  appendTransactionMessageInstructions,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import type { Env } from "./env";
import { rpcOf, sponsorSigner } from "./live/chain";

export const vaultEnabled = (env: Env) => env.VAULT_ENABLED === "1";

type Rpc = ReturnType<typeof rpcOf>;
let cfg: { at: number; feeBps: number; treasury: Address; pausedUntil: bigint } | null = null;
/** Fee and treasury from the vault account (cached for a minute; the fee only moves within 1..10 bps). */
export async function vaultConfig(rpc: Rpc) {
  if (cfg && Date.now() - cfg.at < 60_000) return cfg;
  const [vault] = await findVaultPda();
  const v = (await fetchVault(rpc, vault)).data;
  cfg = { at: Date.now(), feeBps: v.feeBps, treasury: v.treasury, pausedUntil: v.pausedUntil };
  return cfg;
}

/** The app fee for an open: the instruction to prepend, and the fee in USD for the confirmation screen. */
export async function feeInstruction(env: Env, rpc: Rpc, owner: Address, sym: MarketSym, requestKey: Address, sizeUsd: number) {
  if (!vaultEnabled(env)) return null;
  const c = await vaultConfig(rpc);
  if (Number(c.pausedUntil) > Date.now() / 1000) return null; // paused: trade without the fee (and without coverage)
  const notional = BigInt(Math.round(sizeUsd * 1e6));
  const ix = await collectFeeIx({ trader: createNoopSigner(owner), sym, requestKey, notionalUsd6: notional });
  return { ix, feeUsd: Number(feeFor(notional, c.feeBps)) / 1e6 };
}

/** For a close: the trader's checkpoint of the position's active coverage, or null if there is none. */
export async function closeCheckpointInstruction(env: Env, rpc: Rpc, owner: Address, sym: MarketSym, position: Address) {
  if (!vaultEnabled(env)) return null;
  const pos = await readPosition(rpc, position);
  if (!pos) return null;
  const cov = await fetchMaybeJupCoverage(rpc, await coverageAddress(position, pos.openTime));
  if (!cov.exists || cov.data.status !== 0) return null;
  return checkpointForCloseIx({
    trader: createNoopSigner(owner),
    sym,
    position,
    openTime: pos.openTime,
    collateralCustody: pos.collateralCustody,
  });
}

/* ---------------- crank ---------------- */

export type CrankResult = { ok: true; detail?: string } | { ok: false; retry: boolean; error: string };

/** A failed simulation as a short string (stored in cov_error, matched by name): the Anchor error name when the
 *  program logged one, else the RPC error as JSON. Kit decodes RPC integers as bigint (e.g. `{ Custom: 0n }` from
 *  the System program, `{ InsufficientFundsForRent: { account_index: 0n } }`), which plain JSON.stringify rejects. */
export function simErrorCode(logs: readonly string[] | null | undefined, err: unknown): string {
  const named = /Error Code: (\w+)/.exec((logs ?? []).join("\n"))?.[1];
  if (named) return named;
  return JSON.stringify(err, (_k, v) =>
    typeof v === "bigint"
      ? v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= -BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(v)
        : v.toString()
      : v,
  );
}

async function sendCrank(env: Env, ixs: Instruction[]): Promise<CrankResult> {
  const signer = await sponsorSigner(env);
  if (!signer) return { ok: false, retry: false, error: "no fee payer configured for the crank" };
  const rpc = rpcOf(env);
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const b64 = getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(msg));
  const sim = await rpc.simulateTransaction(b64, { encoding: "base64", sigVerify: true }).send();
  if (sim.value.err) {
    const code = simErrorCode(sim.value.logs, sim.value.err);
    // Retry later for conditions that clear with time; give up on the rest.
    const retry = /EpochCapReached|Paused|WindowOpen|BlockhashNotFound/.test(code);
    return { ok: false, retry, error: code };
  }
  const sig = await rpc.sendTransaction(b64, { encoding: "base64", skipPreflight: true }).send();
  return { ok: true, detail: sig };
}

export type RegisterDecision = { kind: "registered" } | { kind: "retry"; error: string } | { kind: "give_up"; error: string };

/** What to do after a registration attempt. An attempt that threw counts as retryable. Retries stop a minute before
 *  the fee receipt expires; after that the fee is refunded instead, so the trader never pays for coverage they lack. */
export function registerDecision(r: CrankResult, nowSec: number, submittedAtSec: number): RegisterDecision {
  if (r.ok) return { kind: "registered" };
  if (r.retry && nowSec < submittedAtSec + FEE_RECEIPT_TTL_SEC - 60) return { kind: "retry", error: r.error };
  return { kind: "give_up", error: r.error };
}

/** After a fill: prove it and start coverage. Returns the position's open time when registered. */
export async function crankRegister(env: Env, p: { requestKey: string; position: string }) {
  const rpc = rpcOf(env);
  const receipt = await fetchMaybeFeeReceipt(rpc, await receiptAddress(address(p.requestKey)));
  if (!receipt.exists) return { result: { ok: false, retry: false, error: "no fee receipt" } as CrankResult, openTime: null };
  const pos = await readPosition(rpc, address(p.position));
  if (!pos) return { result: { ok: false, retry: false, error: "position not found" } as CrankResult, openTime: null };
  const signer = (await sponsorSigner(env))!;
  const { treasury } = await vaultConfig(rpc);
  const ix = await registerIx({
    cranker: signer,
    receipt: receipt.data,
    position: address(p.position),
    collateralCustody: pos.collateralCustody,
    openTime: pos.openTime,
    treasury,
  });
  return { result: await sendCrank(env, [ix]), openTime: Number(pos.openTime) };
}

/** After 24h or once the position closed: record what is owed and pay it. Idempotent. */
export type SettleStep =
  | { state: "paid"; paid: number | null }
  | { state: "pending"; inMs: number }
  | { state: "failed"; error: string; retryMs: number | null };

/** Settle in two steps, one per call: first the checkpoint (records what is owed), then the payment, so the amount
 *  paid can be read from the checkpointed coverage and shown to the trader. `paid: null` = settled earlier. */
export async function crankSettle(env: Env, p: { position: string; openTime: number }): Promise<SettleStep> {
  const rpc = rpcOf(env);
  const cov = await fetchMaybeJupCoverage(rpc, await coverageAddress(address(p.position), BigInt(p.openTime)));
  if (!cov.exists) return { state: "paid", paid: null };
  const signer = (await sponsorSigner(env))!;
  if (cov.data.status === 0) {
    const r = await sendCrank(env, [await checkpointIx({ signer, coverage: cov.data })]);
    return r.ok ? { state: "pending", inMs: 10_000 } : { state: "failed", error: r.error, retryMs: r.retry ? 5 * 60_000 : null };
  }
  const r = await sendCrank(env, [await settleIx({ coverage: cov.data })]);
  if (r.ok) return { state: "paid", paid: Number(cov.data.owed) / 1e6 };
  return { state: "failed", error: r.error, retryMs: r.retry ? 5 * 60_000 : null };
}

export type CoverageView =
  | { state: "active"; endsAt: number }
  | { state: "settling" }
  | { state: "paid"; paid: number | null }
  | { state: "none"; reason: string };

/** What the app shows about a position's coverage, from its D1 row. Null when the trade had no app fee. */
export function coverageView(
  row: { cov_state?: string | null; cov_open_time?: number | null; cov_paid?: number | null; cov_error?: string | null },
  nowSec: number,
): CoverageView | null {
  switch (row.cov_state) {
    case "registered": {
      const endsAt = (row.cov_open_time ?? 0) + COVER_WINDOW_SEC;
      return nowSec < endsAt ? { state: "active", endsAt } : { state: "settling" };
    }
    case "settled":
      return { state: "paid", paid: row.cov_paid ?? null };
    case "none":
      return {
        state: "none",
        reason: /MarketFull|BreakerTripped|InsufficientFree|Paused/.test(row.cov_error ?? "")
          ? "Coverage was full when this trade filled. Your app fee is refunded."
          : "This trade added to a position that was already covered. Your app fee is refunded.",
      };
    default:
      return null;
  }
}

/** Public vault facts for the app: is coverage on, the fee, the cap, the window. */
export async function vaultInfo(env: Env) {
  if (!vaultEnabled(env)) return { enabled: false as const };
  const rpc = rpcOf(env);
  const c = await vaultConfig(rpc);
  const market = await fetchMaybeMarket(rpc, await marketAddress("SOL"));
  return {
    enabled: true as const,
    paused: Number(c.pausedUntil) > Date.now() / 1000,
    feeBps: c.feeBps,
    capBps: market.exists ? market.data.capBps : null,
    windowHours: COVER_WINDOW_SEC / 3600,
  };
}

/** The order never filled: return the trader's fee once the receipt has expired. */
export async function crankRefund(env: Env, requestKey: string): Promise<CrankResult> {
  const rpc = rpcOf(env);
  const receipt = await fetchMaybeFeeReceipt(rpc, await receiptAddress(address(requestKey)));
  if (!receipt.exists) return { ok: true, detail: "nothing to refund" };
  return sendCrank(env, [await refundIx({ receipt: receipt.data })]);
}

const CLOCK_SYSVAR = address("SysvarC1ock11111111111111111111111111111111");
/** The chain's clock (unix seconds) from the Clock sysvar: the time the program itself checks windows against. */
export async function chainNowSec(env: Env) {
  const a = await rpcOf(env).getAccountInfo(CLOCK_SYSVAR, { encoding: "base64" }).send();
  if (!a.value) throw new Error("no clock sysvar");
  const b = Uint8Array.from(atob(a.value.data[0]), (c) => c.charCodeAt(0));
  return Number(new DataView(b.buffer).getBigInt64(32, true));
}

/** When the coverage for a position can be settled by the crank. */
export const settleDueAt = (openTimeSec: number) => openTimeSec + COVER_WINDOW_SEC + 60;
