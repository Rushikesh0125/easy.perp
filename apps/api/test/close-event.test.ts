/* Exact receipts: Jupiter's close events decoded from a transaction's self-CPI inner instructions. */
import {
  closeEventsIn,
  EVENT_IX_TAG,
  getDecreasePositionEventEventEncoder,
  getLiquidateFullPositionEventEventEncoder,
  type JsonTx,
  PERPS_PROGRAM,
} from "@easyperp/jupiter";
import { type Address, address, getBase58Decoder, none } from "@solana/kit";
import { describe, expect, it } from "vitest";

const POS: Address = address("5BZWY6XWPxuWFxs2jagkmUkCoBWmJ6c4YEArr83hYBWk");
const OTHER = address("11111111111111111111111111111111");
const K = address("SysvarC1ock11111111111111111111111111111111");
const $ = (n: number) => BigInt(Math.round(n * 1e6));
const b58 = getBase58Decoder();
const asIx = (ev: Uint8Array) => {
  const data = new Uint8Array(EVENT_IX_TAG.length + ev.length);
  data.set(EVENT_IX_TAG);
  data.set(ev, EVENT_IX_TAG.length);
  return b58.decode(data);
};

const decrease = (position = POS) =>
  getDecreasePositionEventEventEncoder().encode({
    positionKey: position,
    positionSide: 1,
    positionCustody: K,
    positionCollateralCustody: K,
    positionSizeUsd: $(500),
    positionMint: K,
    positionRequestKey: K,
    positionRequestMint: K,
    positionRequestChange: 2,
    positionRequestType: 0,
    hasProfit: false,
    pnlDelta: $(12.5),
    owner: K,
    pool: K,
    sizeUsdDelta: $(500),
    transferAmountUsd: $(36.2),
    transferToken: none(),
    price: $(141.25),
    priceSlippage: none(),
    feeUsd: $(1.3),
    openTime: 0n,
    referral: none(),
    positionFeeUsd: $(0.3),
    fundingFeeUsd: $(0.9),
    priceImpactFeeUsd: $(0.1),
    originalPositionCollateralUsd: $(50),
    positionCollateralUsd: 0n,
    positionOpenTime: 0n,
    positionPrice: $(144.8),
  }) as Uint8Array;

function tx(ixs: { program: number; data: string }[], err: unknown = null): JsonTx {
  return {
    transaction: { message: { accountKeys: [K, OTHER] } },
    meta: {
      err,
      loadedAddresses: { writable: [], readonly: [PERPS_PROGRAM] }, // the perps program arrives via a lookup table
      innerInstructions: [{ instructions: ixs.map((i) => ({ programIdIndex: i.program, data: i.data })) }],
    },
  };
}

describe("close events", () => {
  it("decodes a decrease for the position", () => {
    const [e] = closeEventsIn(tx([{ program: 2, data: asIx(decrease()) }]), POS);
    expect(e).toMatchObject({ kind: "decrease", price: 141.25, pnl: -12.5, returned: 36.2, borrowUsd: 0.9, sizeUsd: 500 });
  });

  it("ignores other positions, other programs, and failed transactions", () => {
    expect(closeEventsIn(tx([{ program: 2, data: asIx(decrease(OTHER)) }]), POS)).toEqual([]);
    expect(closeEventsIn(tx([{ program: 1, data: asIx(decrease()) }]), POS)).toEqual([]); // forged by another program
    expect(closeEventsIn(tx([{ program: 2, data: asIx(decrease()) }], { InstructionError: [0, "x"] }), POS)).toEqual([]);
    expect(closeEventsIn(tx([{ program: 2, data: "1111" }]), POS)).toEqual([]);
  });

  it("decodes a liquidation", () => {
    const ev = getLiquidateFullPositionEventEventEncoder().encode({
      positionKey: POS,
      positionSide: 1,
      positionCustody: K,
      positionCollateralCustody: K,
      positionCollateralMint: K,
      positionMint: K,
      positionSizeUsd: $(500),
      hasProfit: false,
      pnlDelta: $(45),
      owner: K,
      pool: K,
      transferAmountUsd: 0n,
      transferToken: 0n,
      price: $(131),
      feeUsd: $(2),
      liquidationFeeUsd: $(1),
      openTime: 0n,
      positionFeeUsd: $(0.3),
      fundingFeeUsd: $(0.7),
      priceImpactFeeUsd: 0n,
      originalPositionCollateralUsd: $(50),
      positionCollateralUsd: 0n,
      positionOpenTime: 0n,
      positionPrice: $(144.8),
    }) as Uint8Array;
    const [e] = closeEventsIn(tx([{ program: 2, data: asIx(ev) }]), POS);
    expect(e).toMatchObject({ kind: "liquidation", price: 131, pnl: -45, returned: 0, liquidationFeeUsd: 1 });
  });
});
