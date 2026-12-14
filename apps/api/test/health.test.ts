/* Market status: price feed age and pool room, from Jupiter's own accounts. */
import { DOVES_AG, POOL_LEVELS, poolSide, readPublishTime } from "@easyperp/jupiter";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "../src/live/health";
import { simFailureMessage } from "../src/live/chain";
import { ORDER_MESSAGES } from "../src/live/flow";

// Only the fields poolSide reads. Amounts in token units: 1e9 per SOL, 1e6 per USDC; USD sizes 6 decimals.
const custody = (o: { decimals: number; owned: bigint; locked: bigint; maxShort?: bigint; shorts?: bigint; maxPos?: bigint }) =>
  ({
    decimals: o.decimals,
    assets: { owned: o.owned, locked: o.locked, globalShortSizes: o.shorts ?? 0n },
    pricing: { maxGlobalShortSizes: o.maxShort ?? 0n },
    maxPositionSizeUsd: o.maxPos ?? 0n,
    debt: 0n,
    borrowLendInterestsAccured: 0n,
  }) as any;

const SOL = 1_000_000_000n,
  USD = 1_000_000n;

describe("price feed", () => {
  it("reads the publish time at the pinned offset", () => {
    const data = new Uint8Array(DOVES_AG.size);
    new DataView(data.buffer).setBigInt64(DOVES_AG.timestampOffset, 1_796_718_497n, true);
    expect(readPublishTime(data)).toBe(1_796_718_497);
  });
});

describe("poolSide", () => {
  const usdc = custody({ decimals: 6, owned: 1_000_000n * USD, locked: 100_000n * USD });
  it("longs: room is free asset tokens up to the full level, in USD", () => {
    const sol = custody({ decimals: 9, owned: 1000n * SOL, locked: 100n * SOL });
    const r = poolSide(sol, usdc, "up", 200);
    expect(r.used).toBeCloseTo(0.1);
    expect(r.roomUsd).toBeCloseTo((POOL_LEVELS.full * 1000 - 100) * 200);
  });
  it("marks a side busy from 80% used", () => {
    const sol = custody({ decimals: 9, owned: 1000n * SOL, locked: 850n * SOL });
    expect(poolSide(sol, usdc, "up", 200).used).toBeGreaterThanOrEqual(POOL_LEVELS.busy);
  });
  it("has no room once the pool is past full", () => {
    const sol = custody({ decimals: 9, owned: 1000n * SOL, locked: 990n * SOL });
    expect(poolSide(sol, usdc, "up", 200).roomUsd).toBe(0);
  });
  it("shorts: borrow USDC and respect the market's short cap", () => {
    const sol = custody({ decimals: 9, owned: 1000n * SOL, locked: 0n, maxShort: 5_000n * USD, shorts: 4_000n * USD });
    expect(poolSide(sol, usdc, "down", 200).roomUsd).toBeCloseTo(1000);
  });
  it("never exceeds Jupiter's max position size", () => {
    const sol = custody({ decimals: 9, owned: 1000n * SOL, locked: 0n, maxPos: 500n * USD });
    expect(poolSide(sol, usdc, "up", 200).roomUsd).toBe(500);
  });
});

describe("plain-language messages", () => {
  const jargon = /keeper|oracle|slippage|rpc|simulation|lamports|custody|pda|on chain/i;
  const all = [
    MESSAGES.paused("SOL"),
    MESSAGES.full(1234.5),
    MESSAGES.full(3),
    ...Object.values(ORDER_MESSAGES),
    simFailureMessage(["Program log: insufficient lamports 10, need 2000"]),
    simFailureMessage(["Program log: Error: insufficient funds"]),
    simFailureMessage(["Program PERP failed: custom program error: 0x1773"]),
    simFailureMessage([]),
  ];
  it.each(all)("has no jargon: %s", (m) => expect(m).not.toMatch(jargon));
  it("tells the user what to do when a trade is too big", () => expect(MESSAGES.full(1234.5)).toContain("$1,234"));
  it("recognises a stale price feed in simulation logs", () =>
    expect(simFailureMessage(["custom program error: 0x179e"])).toContain("Prices are catching up"));
  it("recognises a missing balance", () => expect(simFailureMessage(["insufficient funds"])).toContain("USDC"));
});
