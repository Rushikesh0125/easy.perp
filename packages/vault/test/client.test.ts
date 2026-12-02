import { createHash } from "node:crypto";
import { address, createNoopSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { assetsForShares, collectFeeIx, coverageAddress, feeFor, receiptAddress, sharePrice, sharesForAssets, usdcAta, VAULT_PROGRAM, vaultAccounts, vaultNav } from "../src";

const disc = (name: string) => [...createHash("sha256").update(`global:${name}`).digest().subarray(0, 8)];
const trader = createNoopSigner(address("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"));
const request = address("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");

describe("vault client", () => {
  it("rounds fees exactly like the program", () => {
    expect(feeFor(1_000_000_000n, 2)).toBe(200_000n);
    expect(feeFor(1n, 2)).toBe(1n);
    expect(feeFor(12_345_678n, 3)).toBe(3_704n);
  });

  it("builds collect_fee with the program's discriminator, args and account order", async () => {
    const ix = await collectFeeIx({ trader, sym: "SOL", requestKey: request, notionalUsd6: 10_000_000_000n });
    expect(ix.programAddress).toBe(VAULT_PROGRAM);
    const data = [...ix.data];
    expect(data.slice(0, 8)).toEqual(disc("collect_fee"));
    expect(data[8]).toBe(1); // market id (u16 LE) for SOL
    expect(Buffer.from(ix.data.slice(42, 50)).readBigUInt64LE()).toBe(10_000_000_000n);
    const a = await vaultAccounts();
    const keys = ix.accounts.map((m) => m.address);
    expect(keys[0]).toBe(trader.address);
    expect(keys[1]).toBe(a.vault);
    expect(keys[3]).toBe(await receiptAddress(request));
    expect(keys[4]).toBe(await usdcAta(trader.address));
    expect(keys[5]).toBe(a.feeEscrow);
  });

  it("prices shares exactly like the program", () => {
    // matches math.rs: first $1 deposit mints 1e12 shares and is worth (almost exactly) $1 back
    const s = sharesForAssets(1_000_000n, 0n, 0n);
    expect(s).toBe(1_000_000_000_000n);
    const back = assetsForShares(s, 1_000_000n, s);
    expect(back <= 1_000_000n && back >= 999_999n).toBe(true);
    expect(sharePrice(0n, 0n)).toBeCloseTo(1, 6);
    expect(sharePrice(1_100_000n, s)).toBeCloseTo(1.1, 5);
    expect(vaultNav({ totalAssets: 5n, reserved: 9n })).toBe(0n);
  });

  it("derives a distinct coverage per position open time", async () => {
    expect(await coverageAddress(request, 1n)).not.toBe(await coverageAddress(request, 2n));
  });
});
