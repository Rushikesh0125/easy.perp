/* Jupiter Perps emits its events as self-CPI instructions (Anchor emit_cpi): an inner instruction to the perps
   program whose data is EVENT_IX_TAG + event discriminator + the event. This finds the close of one position in a
   transaction fetched with encoding "json". Only instructions to the perps program itself count, so another
   program can't forge an event. */
import { getBase58Encoder } from "@solana/kit";
import { PERPS_PROGRAM, USD_DECIMALS } from "./constants";
import {
  DECREASE_POSITION_EVENT_EVENT_DISCRIMINATOR,
  getDecreasePositionEventEventDecoder,
  getInstantDecreasePositionEventEventDecoder,
  getLiquidateFullPositionEventEventDecoder,
  INSTANT_DECREASE_POSITION_EVENT_EVENT_DISCRIMINATOR,
  LIQUIDATE_FULL_POSITION_EVENT_EVENT_DISCRIMINATOR,
} from "./generated";

/** sha256("anchor:event")[0..8] */
export const EVENT_IX_TAG = new Uint8Array([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

/** The parts of a getTransaction(…, { encoding: "json" }) result this reads. */
export interface JsonTx {
  transaction: { message: { accountKeys: readonly string[] } };
  meta: {
    err: unknown;
    loadedAddresses?: { writable: readonly string[]; readonly: readonly string[] } | null;
    innerInstructions?: readonly { instructions: readonly { programIdIndex: number; data: string }[] }[] | null;
  } | null;
}

/** A position's close, in USD. `pnl` is the price result (signed); fees are what the close charged. */
export interface CloseEvent {
  kind: "decrease" | "liquidation";
  price: number;
  pnl: number;
  /** Paid out to the owner. */
  returned: number;
  /** Everything the close charged (close fee + borrow + price impact, plus the liquidation fee). */
  feeUsd: number;
  borrowUsd: number;
  closeFeeUsd: number;
  liquidationFeeUsd: number;
  sizeUsd: number;
}

const usd = (v: bigint) => Number(v) / 10 ** USD_DECIMALS;
const startsWith = (a: Uint8Array, b: Uint8Array, at = 0) => b.every((x, i) => a[at + i] === x);
const b58 = getBase58Encoder();

/** Every close event in the transaction for `position`, in order. Failed transactions have none. */
export function closeEventsIn(tx: JsonTx, position: string): CloseEvent[] {
  if (!tx.meta || tx.meta.err) return [];
  const keys = [
    ...tx.transaction.message.accountKeys,
    ...(tx.meta.loadedAddresses?.writable ?? []),
    ...(tx.meta.loadedAddresses?.readonly ?? []),
  ];
  const out: CloseEvent[] = [];
  for (const group of tx.meta.innerInstructions ?? [])
    for (const ix of group.instructions) {
      if (keys[ix.programIdIndex] !== PERPS_PROGRAM) continue;
      let data: Uint8Array;
      try {
        data = new Uint8Array(b58.encode(ix.data));
      } catch {
        continue;
      }
      if (data.length < 16 || !startsWith(data, EVENT_IX_TAG)) continue;
      const body = data.subarray(8);
      try {
        if (startsWith(body, DECREASE_POSITION_EVENT_EVENT_DISCRIMINATOR as Uint8Array)) {
          const e = getDecreasePositionEventEventDecoder().decode(body);
          if (e.positionKey === position) out.push(decrease(e, "decrease"));
        } else if (startsWith(body, INSTANT_DECREASE_POSITION_EVENT_EVENT_DISCRIMINATOR as Uint8Array)) {
          const e = getInstantDecreasePositionEventEventDecoder().decode(body);
          if (e.positionKey === position) out.push(decrease(e, "decrease"));
        } else if (startsWith(body, LIQUIDATE_FULL_POSITION_EVENT_EVENT_DISCRIMINATOR as Uint8Array)) {
          const e = getLiquidateFullPositionEventEventDecoder().decode(body);
          if (e.positionKey === position)
            out.push({
              ...decrease({ ...e, sizeUsdDelta: e.positionSizeUsd }, "liquidation"),
              liquidationFeeUsd: usd(e.liquidationFeeUsd),
            });
        }
      } catch {
        // A different version of the event layout: skip it and let the caller fall back to an estimate.
      }
    }
  return out;
}

function decrease(
  e: {
    hasProfit: boolean;
    pnlDelta: bigint;
    price: bigint;
    transferAmountUsd: bigint;
    feeUsd: bigint;
    fundingFeeUsd: bigint;
    positionFeeUsd: bigint;
    sizeUsdDelta: bigint;
  },
  kind: CloseEvent["kind"],
): CloseEvent {
  return {
    kind,
    price: usd(e.price),
    pnl: (e.hasProfit ? 1 : -1) * usd(e.pnlDelta),
    returned: usd(e.transferAmountUsd),
    feeUsd: usd(e.feeUsd),
    borrowUsd: usd(e.fundingFeeUsd),
    closeFeeUsd: usd(e.positionFeeUsd),
    liquidationFeeUsd: 0,
    sizeUsd: usd(e.sizeUsdDelta),
  };
}
