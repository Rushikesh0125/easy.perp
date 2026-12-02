/* easy.perp funding vault client: the generated Codama client plus explicit builders for the instructions the app
   uses. Every account is passed explicitly (never resolved from guesses), matching onchain/programs/funding_vault. */
import { CUSTODY } from "@easyperp/jupiter";
import { type Address, address, type TransactionSigner } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  type FeeReceipt,
  FUNDING_VAULT_PROGRAM_ADDRESS,
  findCoveragePda,
  findFeeEscrowPda,
  findMarketPda,
  findReceiptPda,
  findStakePda,
  findVaultAuthPda,
  findVaultPda,
  findVaultUsdcPda,
  getCheckpointJupInstruction,
  getCancelWithdrawInstruction,
  getCollectFeeInstruction,
  getCompleteWithdrawInstruction,
  getDepositInstruction,
  getRefundFeeInstruction,
  getRegisterJupCoverageInstruction,
  getRequestWithdrawInstruction,
  getSettleJupCoverageInstruction,
  type JupCoverage,
} from "./generated";

export * from "./generated";

export const VAULT_PROGRAM = FUNDING_VAULT_PROGRAM_ADDRESS;
/** Market ids registered with `set_market` (asset custody must match). */
export const VAULT_MARKETS = { SOL: 1, ETH: 2, BTC: 3 } as const;
export type VaultSym = keyof typeof VAULT_MARKETS;
/** Mirrors of the program's constants. */
export const COVER_WINDOW_SEC = 86_400;
export const FEE_RECEIPT_TTL_SEC = 15 * 60;
export const MAX_FEE_BPS = 10;
const SYSTEM = address("11111111111111111111111111111111");
/** Native USDC on Solana (the program pins the same mint). */
export const USDC_MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

/** Same rounding as the program: ceil(notional × bps / 10,000), at least 1 unit. Both in USDC base units. */
export const feeFor = (notionalUsd6: bigint, feeBps: number) => {
  const f = (notionalUsd6 * BigInt(feeBps) + 9_999n) / 10_000n;
  return f > 0n ? f : 1n;
};

export async function vaultAccounts() {
  const [[vault], [vaultAuth], [vaultUsdc], [feeEscrow]] = await Promise.all([
    findVaultPda(),
    findVaultAuthPda(),
    findVaultUsdcPda(),
    findFeeEscrowPda(),
  ]);
  return { vault, vaultAuth, vaultUsdc, feeEscrow };
}
export const marketAddress = async (sym: VaultSym) => (await findMarketPda({ marketId: VAULT_MARKETS[sym] }))[0];
export const receiptAddress = async (requestKey: Address) => (await findReceiptPda({ requestKey }))[0];
export const coverageAddress = async (position: Address, openTime: bigint) => (await findCoveragePda({ position, openTime }))[0];
export const usdcAta = async (owner: Address) =>
  (await findAssociatedTokenPda({ owner, mint: USDC_MINT, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];

/** Inside the trader's open transaction, before the Jupiter request: escrow the app fee under a receipt keyed by
 *  the Jupiter PositionRequest. The trader signs and pays the receipt rent. */
export async function collectFeeIx(p: { trader: TransactionSigner; sym: VaultSym; requestKey: Address; notionalUsd6: bigint }) {
  const a = await vaultAccounts();
  return getCollectFeeInstruction({
    payer: p.trader,
    vault: a.vault,
    market: await marketAddress(p.sym),
    receipt: await receiptAddress(p.requestKey),
    payerUsdc: await usdcAta(p.trader.address),
    feeEscrow: a.feeEscrow,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    systemProgram: SYSTEM,
    marketId: VAULT_MARKETS[p.sym],
    requestKey: p.requestKey,
    notionalUsd: p.notionalUsd6,
  });
}

/** Permissionless: prove the fill and start coverage. `receipt` is the decoded FeeReceipt. */
export async function registerIx(p: {
  cranker: TransactionSigner;
  receipt: FeeReceipt;
  position: Address;
  collateralCustody: Address;
  openTime: bigint;
  treasury: Address;
}) {
  const a = await vaultAccounts();
  const [market] = await findMarketPda({ marketId: p.receipt.marketId });
  return getRegisterJupCoverageInstruction({
    cranker: p.cranker,
    vault: a.vault,
    market,
    receipt: await receiptAddress(p.receipt.requestKey),
    payer: p.receipt.payer,
    position: p.position,
    collateralCustody: p.collateralCustody,
    coverage: await coverageAddress(p.position, p.openTime),
    vaultAuth: a.vaultAuth,
    feeEscrow: a.feeEscrow,
    vaultUsdc: a.vaultUsdc,
    treasury: p.treasury,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    systemProgram: SYSTEM,
    openTime: p.openTime,
  });
}

/** Record what a coverage owes. Anyone after 24h or once the position changed; the trader any time (their close). */
export async function checkpointIx(p: { signer: TransactionSigner; coverage: JupCoverage }) {
  const [market] = await findMarketPda({ marketId: p.coverage.marketId });
  return getCheckpointJupInstruction({
    signer: p.signer,
    market,
    coverage: await coverageAddress(p.coverage.position, p.coverage.openTime),
    position: p.coverage.position,
    collateralCustody: p.coverage.collateralCustody,
  });
}

/** The trader's own close: checkpoint before the coverage is known (by position + open time). */
export async function checkpointForCloseIx(p: {
  trader: TransactionSigner;
  sym: VaultSym;
  position: Address;
  openTime: bigint;
  collateralCustody: Address;
}) {
  return getCheckpointJupInstruction({
    signer: p.trader,
    market: await marketAddress(p.sym),
    coverage: await coverageAddress(p.position, p.openTime),
    position: p.position,
    collateralCustody: p.collateralCustody,
  });
}

/** Pay a checkpointed coverage to the position owner's USDC account; rent goes back to whoever registered it. */
export async function settleIx(p: { coverage: JupCoverage }) {
  const a = await vaultAccounts();
  const [market] = await findMarketPda({ marketId: p.coverage.marketId });
  return getSettleJupCoverageInstruction({
    vault: a.vault,
    market,
    coverage: await coverageAddress(p.coverage.position, p.coverage.openTime),
    rentPayer: p.coverage.rentPayer,
    vaultAuth: a.vaultAuth,
    vaultUsdc: a.vaultUsdc,
    traderUsdc: await usdcAta(p.coverage.trader),
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
}

/** Return an unconsumed fee after FEE_RECEIPT_TTL_SEC (the trade never filled). */
export async function refundIx(p: { receipt: FeeReceipt }) {
  const a = await vaultAccounts();
  return getRefundFeeInstruction({
    vault: a.vault,
    receipt: await receiptAddress(p.receipt.requestKey),
    payer: p.receipt.payer,
    payerUsdc: p.receipt.payerUsdc,
    vaultAuth: a.vaultAuth,
    feeEscrow: a.feeEscrow,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
}

/* ---- stakers. Use these, not the generated *Async builders: Codama silently fills accounts that have no seeds in the
   IDL (like vault_usdc here) with the program's own address, which the program then rejects. ---- */
export async function depositIx(p: { staker: TransactionSigner; assets: bigint }) {
  const a = await vaultAccounts();
  return getDepositInstruction({
    staker: p.staker,
    vault: a.vault,
    stake: (await findStakePda({ staker: p.staker.address }))[0],
    stakerUsdc: await usdcAta(p.staker.address),
    vaultUsdc: a.vaultUsdc,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    systemProgram: SYSTEM,
    assets: p.assets,
  });
}
export async function requestWithdrawIx(p: { staker: TransactionSigner; shares: bigint }) {
  const a = await vaultAccounts();
  return getRequestWithdrawInstruction({
    staker: p.staker,
    vault: a.vault,
    stake: (await findStakePda({ staker: p.staker.address }))[0],
    shares: p.shares,
  });
}
export async function completeWithdrawIx(p: { staker: TransactionSigner }) {
  const a = await vaultAccounts();
  return getCompleteWithdrawInstruction({
    staker: p.staker,
    vault: a.vault,
    stake: (await findStakePda({ staker: p.staker.address }))[0],
    vaultAuth: a.vaultAuth,
    vaultUsdc: a.vaultUsdc,
    stakerUsdc: await usdcAta(p.staker.address),
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
}

export async function cancelWithdrawIx(p: { staker: TransactionSigner }) {
  const a = await vaultAccounts();
  return getCancelWithdrawInstruction({
    staker: p.staker,
    vault: a.vault,
    stake: (await findStakePda({ staker: p.staker.address }))[0],
  });
}

/* ---- share maths, mirroring onchain/programs/funding_vault/src/math.rs (same rounding) ---- */
export const SHARE_OFFSET = 1_000_000n;
export const WITHDRAW_COOLDOWN_SEC = 7 * 86_400;
/** NAV that prices shares: tracked assets minus what is reserved for traders. */
export const vaultNav = (v: { totalAssets: bigint; reserved: bigint }) => (v.totalAssets > v.reserved ? v.totalAssets - v.reserved : 0n);
export const assetsForShares = (shares: bigint, nav: bigint, supply: bigint) => (shares * (nav + 1n)) / (supply + SHARE_OFFSET);
export const sharesForAssets = (assets: bigint, nav: bigint, supply: bigint) => (assets * (supply + SHARE_OFFSET)) / (nav + 1n);
/** Value of one launch-day dollar now (1.0 at launch): the share price, normalised. */
export const sharePrice = (nav: bigint, supply: bigint) => Number(((nav + 1n) * 1_000_000_000_000n) / (supply + SHARE_OFFSET)) / 1e6;

/** The collateral custody whose interest a position pays: the asset for longs, USDC for shorts. */
export const collateralCustodyFor = (sym: VaultSym, dir: "up" | "down") => (dir === "up" ? CUSTODY[sym] : CUSTODY.USDC);
