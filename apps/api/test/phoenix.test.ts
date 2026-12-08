import { PHOENIX } from "@easyperp/core";
import { EMBER_PROGRAM, liqEstimate, PHOENIX_PROGRAM } from "@easyperp/phoenix";
import {
  AccountRole,
  type Address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  generateKeyPairSigner,
  getTransactionEncoder,
  type Instruction,
  type KeyPairSigner,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { beforeAll, describe, expect, it } from "vitest";
import { phxFork } from "../src/live/phoenix";
import { validateOrder } from "../src/live/validate";
import { checkSponsorPolicy } from "../src/sponsor";

const good = { idemKey: "EP-PHX123", sym: "SOL", dir: "up" as const, collUsd: 20, sizeUsd: 100, stop: 70, target: 80 };

describe("validateOrder on Phoenix", () => {
  const P = 72;
  it("accepts a sane long at 5x", () => expect(validateOrder(good, P, PHOENIX)).toMatchObject({ ok: true }));
  it("caps leverage at Phoenix's 25x on SOL", () =>
    expect(validateOrder({ ...good, sizeUsd: 600, stop: 71.5 }, P, PHOENIX)).toMatchObject({
      ok: false,
      error: expect.stringContaining("25× on Phoenix Perps"),
    }));
  it("allows 40x on BTC", () =>
    expect(
      validateOrder({ ...good, sym: "BTC", sizeUsd: 700, stop: 47_400, target: 49_000 }, 47_500, PHOENIX),
    ).toMatchObject({ ok: true }));
  it("uses Phoenix's $5 minimum", () => {
    expect(validateOrder({ ...good, collUsd: 6, sizeUsd: 30 }, P, PHOENIX)).toMatchObject({ ok: true });
    expect(validateOrder({ ...good, collUsd: 4, sizeUsd: 20 }, P, PHOENIX)).toMatchObject({ ok: false });
  });
  it("checks the exit against Phoenix's forced-close price (2% maintenance at 25x)", () => {
    // 20x: forced close about (1/20 - 0.02) = 3% below entry, so an exit 4% below is past it.
    expect(validateOrder({ ...good, sizeUsd: 400, stop: 69.1 }, P, PHOENIX)).toMatchObject({
      ok: false,
      error: expect.stringContaining("forced-close"),
    });
  });
});

let user: KeyPairSigner, sponsor: KeyPairSigner;
beforeAll(async () => {
  [user, sponsor] = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner()]);
});
const lifetime = { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 1n };
async function wire(ixs: Instruction[]) {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(sponsor.address), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const tx = await partiallySignTransaction([user.keyPair], compileTransaction(msg));
  return new Uint8Array(getTransactionEncoder().encode(tx));
}
const ix = (program: Address, accounts: { address: Address; role: AccountRole }[]): Instruction => ({
  programAddress: program,
  accounts,
  data: new Uint8Array([1, 2, 3]),
});

describe("sponsor policy and Phoenix", () => {
  it("sponsors Phoenix and Ember instructions signed by the user", async () => {
    const r = checkSponsorPolicy(
      await wire([
        ix(EMBER_PROGRAM, [{ address: user.address, role: AccountRole.WRITABLE_SIGNER }]),
        ix(PHOENIX_PROGRAM, [{ address: user.address, role: AccountRole.READONLY_SIGNER }]),
      ]),
      sponsor.address,
      user.address,
    );
    expect(r).toMatchObject({ ok: true });
  });
  it("refuses a Phoenix instruction that names the sponsor (it could be made to pay)", async () => {
    const r = checkSponsorPolicy(
      await wire([
        ix(PHOENIX_PROGRAM, [
          { address: user.address, role: AccountRole.READONLY_SIGNER },
          { address: sponsor.address, role: AccountRole.WRITABLE },
        ]),
      ]),
      sponsor.address,
      user.address,
    );
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("only pay the network fee") });
  });
});

describe("Phoenix fork mode", () => {
  const env = (PHOENIX_FORK: string | undefined, RPC_URL: string | undefined) => ({ PHOENIX_FORK, RPC_URL }) as never;
  it("is on only with the flag and a localhost RPC", () => {
    expect(phxFork(env("1", "http://127.0.0.1:8899"))).toBe(true);
    expect(phxFork(env("1", "http://localhost:8899"))).toBe(true);
  });
  it("never applies to a remote RPC, even with the flag", () => {
    expect(phxFork(env("1", "https://mainnet.helius-rpc.com/?api-key=x"))).toBe(false);
    expect(phxFork(env("1", "http://127.0.0.1.evil.com"))).toBe(false);
    expect(phxFork(env("1", undefined))).toBe(false);
    expect(phxFork(env(undefined, "http://127.0.0.1:8899"))).toBe(false);
  });
});

describe("Phoenix liquidation estimate", () => {
  it("is where equity meets maintenance margin (half the initial margin at max leverage)", () => {
    // Short 4.16 SOL at $60.02 backed by $49.91, 25x max: (4.16·60.02 + 49.91) / (4.16·1.02).
    const short = liqEstimate({ dir: "down", size: 4.16, entry: 60.02 }, 49.91, 25)!;
    expect(short).toBeCloseTo(70.6, 1);
    const eq = 49.91 + -4.16 * (short - 60.02);
    expect(eq).toBeCloseTo(4.16 * short * 0.02, 6);
    // Long: below entry, by the same rule.
    const long = liqEstimate({ dir: "up", size: 4.16, entry: 60.02 }, 49.91, 25)!;
    expect(long).toBeLessThan(60.02);
    expect(49.91 + 4.16 * (long - 60.02)).toBeCloseTo(4.16 * long * 0.02, 6);
  });
  it("has none when the backing covers any price", () => {
    expect(liqEstimate({ dir: "up", size: 1, entry: 60 }, 100, 25)).toBeNull();
  });
});
