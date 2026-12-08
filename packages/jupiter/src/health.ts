/* Market health, read from Jupiter's own accounts: is the price feed fresh, and is there room in the pool for a trade.
   Pure where possible (the room maths takes decoded custodies) so it is unit-tested. */
import { type Address, fetchEncodedAccount } from "@solana/kit";
import { DOVES_PROGRAM, USD_DECIMALS } from "./constants";
import type { Custody } from "./generated";
import { locked, owned } from "./math";
import type { Rpc } from "./rpc";

/** Jupiter fills against the Doves "Ag" price feed. Its accounts are 394 bytes with the publish time (i64, unix
 *  seconds) at byte 177. Checked on mainnet 2026-12-08 for SOL, ETH and BTC. */
export const DOVES_AG = { size: 394, timestampOffset: 177 };

/** Utilization levels: from `busy` the borrow fee climbs past its target rate; past `full` we don't send opens. */
export const POOL_LEVELS = { busy: 0.8, full: 0.95 };

/** Seconds since the price feed last updated, or null if it can't be read (unknown layout, RPC trouble). */
export async function priceFeedAgeSec(rpc: Rpc, feed: Address, nowSec: number): Promise<number | null> {
  try {
    const a = await fetchEncodedAccount(rpc, feed);
    if (!a.exists || a.programAddress !== DOVES_PROGRAM || a.data.length !== DOVES_AG.size) return null;
    return nowSec - readPublishTime(a.data);
  } catch {
    return null;
  }
}

export function readPublishTime(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return Number(view.getBigInt64(DOVES_AG.timestampOffset, true));
}

export interface PoolSide {
  /** Utilization of the custody this side borrows from (0–1), now. */
  used: number;
  /** The largest position size (USD) that keeps utilization under POOL_LEVELS.full and inside Jupiter's caps. */
  roomUsd: number;
}

const tokens = (v: bigint, decimals: number) => Number(v) / 10 ** decimals;

/** Longs borrow the asset itself; shorts borrow USDC and also count against the market's global short cap. */
export function poolSide(asset: Custody, usdc: Custody, dir: "up" | "down", price: number): PoolSide {
  const c = dir === "up" ? asset : usdc;
  const o = tokens(owned(c), c.decimals);
  const l = tokens(locked(c), c.decimals);
  const used = o > 0 ? l / o : 1;
  // Free tokens before the custody passes the "full" level, in USD.
  let room = Math.max(0, POOL_LEVELS.full * o - l) * (dir === "up" ? price : 1);
  if (dir === "down" && asset.pricing.maxGlobalShortSizes > 0n) {
    const shortRoom = tokens(asset.pricing.maxGlobalShortSizes - asset.assets.globalShortSizes, USD_DECIMALS);
    room = Math.min(room, Math.max(0, shortRoom));
  }
  const maxPos = tokens(asset.maxPositionSizeUsd, USD_DECIMALS);
  if (maxPos > 0) room = Math.min(room, maxPos);
  return { used, roomUsd: room };
}
