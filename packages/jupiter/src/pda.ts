import { type Address, getAddressEncoder, getProgramDerivedAddress, getU64Encoder } from "@solana/kit";
import { EVENT_AUTHORITY, JLP_POOL, PERPS_PROGRAM } from "./constants";
import type { Side } from "./generated";

const enc = getAddressEncoder();
const te = new TextEncoder();

export async function perpetualsPda() {
  const [a] = await getProgramDerivedAddress({ programAddress: PERPS_PROGRAM, seeds: [te.encode("perpetuals")] });
  return a;
}

/** One Position account per (owner, custody, collateral custody, side). Same-side adds merge into it. */
export async function positionPda(owner: Address, custody: Address, collateralCustody: Address, side: Side.Long | Side.Short) {
  const [a] = await getProgramDerivedAddress({
    programAddress: PERPS_PROGRAM,
    seeds: [
      te.encode("position"),
      enc.encode(owner),
      enc.encode(JLP_POOL),
      enc.encode(custody),
      enc.encode(collateralCustody),
      Uint8Array.of(side),
    ],
  });
  return a;
}

/** A fresh request account per action; `counter` is a random seed so requests never collide. */
export async function positionRequestPda(position: Address, change: "increase" | "decrease", counter = randomCounter()) {
  const [a] = await getProgramDerivedAddress({
    programAddress: PERPS_PROGRAM,
    seeds: [
      te.encode("position_request"),
      enc.encode(position),
      getU64Encoder().encode(counter),
      Uint8Array.of(change === "increase" ? 1 : 2),
    ],
  });
  return { positionRequest: a, counter };
}

export const randomCounter = () => BigInt(Math.floor(Math.random() * 1_000_000_000));
export { EVENT_AUTHORITY };
