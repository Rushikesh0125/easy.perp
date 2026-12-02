/* Instruction builders for the request-fulfillment flow: we create a PositionRequest, a Jupiter keeper executes it.
   Only owner-signed instructions here (no keeper/apiKeeper co-sign), so a third-party app can use them. */
import type { Address, Instruction, TransactionSigner } from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getSyncNativeInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { EVENT_AUTHORITY, JLP_POOL, PERPS_PROGRAM } from "./constants";
import {
  type Custody,
  getCreateDecreasePositionMarketRequestInstruction,
  getCreateDecreasePositionRequest2Instruction,
  getCreateIncreasePositionMarketRequestInstruction,
  RequestType,
  Side,
} from "./generated";
import { perpetualsPda, positionPda, positionRequestPda } from "./pda";

export const NATIVE_MINT = "So11111111111111111111111111111111111111112" as Address;

const ata = async (mint: Address, owner: Address) =>
  (await findAssociatedTokenPda({ mint, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];

/** USD amounts on chain use 6 decimals. */
export const toUsd6 = (v: number) => BigInt(Math.round(v * 1e6));

export interface CustodyRef {
  address: Address;
  data: Custody;
}

export interface OpenParams {
  owner: TransactionSigner;
  /** Market custody (SOL/ETH/BTC). */
  custody: CustodyRef;
  /** Long: the market custody itself. Short: USDC custody. */
  collateralCustody: CustodyRef;
  side: "long" | "short";
  /** Token the owner pays with. Must equal the collateral mint (no swap) unless jupiterMinimumOut is set. */
  inputMint: Address;
  /** Amount of inputMint in base units. */
  collateralTokenDelta: bigint;
  sizeUsd: number;
  /** Worst acceptable price (USD): above market for longs, below for shorts. */
  priceSlippageUsd: number;
  jupiterMinimumOut?: bigint | null;
}

/** Market open (or increase). Wraps SOL when paying in native SOL. */
export async function openMarketRequest(p: OpenParams) {
  const owner = p.owner.address;
  const side = p.side === "long" ? Side.Long : Side.Short;
  const position = await positionPda(owner, p.custody.address, p.collateralCustody.address, side);
  const { positionRequest, counter } = await positionRequestPda(position, "increase");
  const fundingAccount = await ata(p.inputMint, owner);
  const positionRequestAta = await ata(p.inputMint, positionRequest);
  const pre: Instruction[] = [];
  const post: Instruction[] = [];
  if (p.inputMint === NATIVE_MINT) {
    pre.push(
      getCreateAssociatedTokenIdempotentInstruction({ payer: p.owner, ata: fundingAccount, owner, mint: NATIVE_MINT }),
      getTransferSolInstruction({ source: p.owner, destination: fundingAccount, amount: p.collateralTokenDelta }),
      getSyncNativeInstruction({ account: fundingAccount }),
    );
    post.push(getCloseAccountInstruction({ account: fundingAccount, destination: owner, owner: p.owner }));
  }
  const ix = getCreateIncreasePositionMarketRequestInstruction({
    owner: p.owner,
    fundingAccount,
    perpetuals: await perpetualsPda(),
    pool: JLP_POOL,
    position,
    positionRequest,
    positionRequestAta,
    custody: p.custody.address,
    collateralCustody: p.collateralCustody.address,
    inputMint: p.inputMint,
    referral: undefined,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    eventAuthority: EVENT_AUTHORITY,
    program: PERPS_PROGRAM,
    sizeUsdDelta: toUsd6(p.sizeUsd),
    collateralTokenDelta: p.collateralTokenDelta,
    side,
    priceSlippage: toUsd6(p.priceSlippageUsd),
    jupiterMinimumOut: p.jupiterMinimumOut ?? null,
    counter,
  });
  return { instructions: [...pre, ix, ...post], position, positionRequest };
}

export interface PositionRef {
  address: Address;
  owner: TransactionSigner;
  custody: CustodyRef;
  collateralCustody: CustodyRef;
}

/** Take-profit or stop-loss: a Trigger decrease request on the whole position, executed by the keeper when the
 *  oracle crosses triggerPrice. Long TP / short SL trigger above; long SL / short TP trigger below. */
export async function triggerCloseRequest(
  p: PositionRef & {
    triggerPriceUsd: number;
    triggerAbove: boolean;
    desiredMint: Address /** Close only this much (USD); omit for the whole position. */;
    sizeUsd?: number;
  },
) {
  const owner = p.owner.address;
  const { positionRequest, counter } = await positionRequestPda(p.address, "decrease");
  const ix = getCreateDecreasePositionRequest2Instruction({
    owner: p.owner,
    receivingAccount: await ata(p.desiredMint, owner),
    perpetuals: await perpetualsPda(),
    pool: JLP_POOL,
    position: p.address,
    positionRequest,
    positionRequestAta: await ata(p.desiredMint, positionRequest),
    custody: p.custody.address,
    custodyDovesPriceAccount: p.custody.data.dovesAgOracle,
    custodyPythnetPriceAccount: p.custody.data.oracle.oracleAccount,
    collateralCustody: p.collateralCustody.address,
    desiredMint: p.desiredMint,
    referral: undefined,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    eventAuthority: EVENT_AUTHORITY,
    program: PERPS_PROGRAM,
    collateralUsdDelta: 0n,
    sizeUsdDelta: p.sizeUsd ? toUsd6(p.sizeUsd) : 0n,
    requestType: RequestType.Trigger,
    priceSlippage: null,
    jupiterMinimumOut: null,
    triggerPrice: toUsd6(p.triggerPriceUsd),
    triggerAboveThreshold: p.triggerAbove,
    entirePosition: !p.sizeUsd,
    counter,
  });
  return { instructions: [ix], positionRequest };
}

/** Market close of the whole position. */
export async function closeMarketRequest(p: PositionRef & { desiredMint: Address; priceSlippageUsd: number }) {
  const owner = p.owner.address;
  const { positionRequest, counter } = await positionRequestPda(p.address, "decrease");
  const receivingAccount = await ata(p.desiredMint, owner);
  const pre: Instruction[] = [
    getCreateAssociatedTokenIdempotentInstruction({ payer: p.owner, ata: receivingAccount, owner, mint: p.desiredMint }),
  ];
  const post: Instruction[] =
    p.desiredMint === NATIVE_MINT
      ? [getCloseAccountInstruction({ account: receivingAccount, destination: owner, owner: p.owner })]
      : [];
  const ix = getCreateDecreasePositionMarketRequestInstruction({
    owner: p.owner,
    receivingAccount,
    perpetuals: await perpetualsPda(),
    pool: JLP_POOL,
    position: p.address,
    positionRequest,
    positionRequestAta: await ata(p.desiredMint, positionRequest),
    custody: p.custody.address,
    collateralCustody: p.collateralCustody.address,
    desiredMint: p.desiredMint,
    referral: undefined,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    eventAuthority: EVENT_AUTHORITY,
    program: PERPS_PROGRAM,
    collateralUsdDelta: 0n,
    sizeUsdDelta: 0n,
    priceSlippage: toUsd6(p.priceSlippageUsd),
    jupiterMinimumOut: null,
    entirePosition: true,
    counter,
  });
  return { instructions: [...pre, ix, ...post], positionRequest };
}
