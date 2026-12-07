import { CUSTODY, nonceAddress, nonceSetupInstructions, openMarketRequest, toNonceWire } from "@easyperp/jupiter";
import {
  type Address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type Instruction,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type KeyPairSigner,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { getAdvanceNonceAccountInstruction, getTransferSolInstruction, getWithdrawNonceAccountInstruction } from "@solana-program/system";
import { exportSPKI, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { verifyPrivyToken } from "../src/auth";
import type { Env } from "../src/env";
import { checkSponsorPolicy } from "../src/sponsor";
import { collectFeeIx } from "@easyperp/vault";

let user: KeyPairSigner, sponsor: KeyPairSigner, other: KeyPairSigner;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as Address;
const lifetime = { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 1n };
const budget = (price = 50_000n, units = 300_000) => [
  getSetComputeUnitLimitInstruction({ units }),
  getSetComputeUnitPriceInstruction({ microLamports: price }),
];

async function wire(ixs: Instruction[], o: { payer?: KeyPairSigner; signWith?: KeyPairSigner[] } = {}) {
  const payer = o.payer ?? sponsor;
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(payer.address), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  let tx = compileTransaction(msg);
  const signWith = o.signWith ?? [user];
  if (signWith.length) tx = await partiallySignTransaction(signWith.map((s) => s.keyPair), tx);
  return new Uint8Array(getTransactionEncoder().encode(tx));
}
async function openIxs(owner = user) {
  const ref = (a: Address) => ({ address: a, data: {} as never });
  return (
    await openMarketRequest({
      owner, custody: ref(CUSTODY.SOL), collateralCustody: ref(CUSTODY.USDC), side: "short", inputMint: USDC,
      collateralTokenDelta: 10_000_000n, sizeUsd: 30, priceSlippageUsd: 70,
    })
  ).instructions;
}

beforeAll(async () => {
  [user, sponsor, other] = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner(), generateKeyPairSigner()]);
});

describe("sponsor policy", () => {
  it("accepts a Jupiter open request signed by the user, with the sponsor as fee payer", async () => {
    const r = checkSponsorPolicy(await wire([...budget(), ...(await openIxs())]), sponsor.address, user.address);
    expect(r).toMatchObject({ ok: true });
  });
  it("accepts an open with the funding vault's fee instruction (the trader pays the receipt rent)", async () => {
    const fee = await collectFeeIx({ trader: user, sym: "SOL", requestKey: other.address, notionalUsd6: 30_000_000n });
    const r = checkSponsorPolicy(await wire([...budget(), fee, ...(await openIxs())]), sponsor.address, user.address);
    expect(r).toMatchObject({ ok: true });
  });
  it("rejects a vault instruction that would make the sponsor pay (as the fee's payer)", async () => {
    const fee = await collectFeeIx({ trader: sponsor, sym: "SOL", requestKey: other.address, notionalUsd6: 30_000_000n });
    const r = checkSponsorPolicy(await wire([...budget(), fee, ...(await openIxs())], { signWith: [user] }), sponsor.address, user.address);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("only pay the network fee") });
  });
  it("rejects when the user has not signed", async () => {
    const r = checkSponsorPolicy(await wire([...budget(), ...(await openIxs())], { signWith: [] }), sponsor.address, user.address);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("must sign") });
  });
  it("rejects a transaction signed by a different wallet than the signed-in one", async () => {
    const r = checkSponsorPolicy(await wire([...budget(), ...(await openIxs(other))], { signWith: [other] }), sponsor.address, user.address);
    expect(r.ok).toBe(false);
  });
  it("rejects when someone else is the fee payer", async () => {
    const r = checkSponsorPolicy(await wire(await openIxs(), { payer: other }), sponsor.address, user.address);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("fee payer") });
  });
  it("rejects any instruction that touches the sponsor (e.g. draining it with a SOL transfer)", async () => {
    const drain = getTransferSolInstruction({ source: createNoopSigner(sponsor.address), destination: user.address, amount: 1_000_000_000n });
    const r = checkSponsorPolicy(await wire([...budget(), ...(await openIxs()), drain]), sponsor.address, user.address);
    expect(r.ok).toBe(false);
  });
  it("allows SOL transfers only from the user (wrapping SOL)", async () => {
    const wrap = getTransferSolInstruction({ source: user, destination: other.address, amount: 1000n });
    expect(checkSponsorPolicy(await wire([...budget(), wrap]), sponsor.address, user.address)).toMatchObject({ ok: true });
  });
  it("rejects programs outside the allowlist", async () => {
    const memo: Instruction = { programAddress: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" as Address, data: new Uint8Array([104, 105]) };
    const r = checkSponsorPolicy(await wire([...budget(), ...(await openIxs()), memo]), sponsor.address, user.address);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("program not allowed") });
  });
  it("caps the priority fee and compute limit", async () => {
    const hi = checkSponsorPolicy(await wire([...budget(5_000_000n), ...(await openIxs())]), sponsor.address, user.address);
    expect(hi).toMatchObject({ ok: false, reason: expect.stringContaining("price") });
    const big = checkSponsorPolicy(await wire([...budget(50_000n, 1_400_000), ...(await openIxs())]), sponsor.address, user.address);
    expect(big).toMatchObject({ ok: false, reason: expect.stringContaining("limit") });
  });
  it("rejects garbage", () => {
    expect(checkSponsorPolicy(new Uint8Array([1, 2, 3]), sponsor.address, user.address).ok).toBe(false);
  });
  describe("durable nonces (dip entries)", () => {
    const rentRpc = { getMinimumBalanceForRentExemption: () => ({ send: async () => 1_447_680n }) } as never;
    const signB64 = async (b64: string, signers = [user]) => {
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(b64));
      return new Uint8Array(getTransactionEncoder().encode(await partiallySignTransaction(signers.map((s) => s.keyPair), tx)));
    };
    const nonceOf = async (authority = user) => ({
      address: await nonceAddress(user.address, "entry"),
      value: "11111111111111111111111111111111",
      authority: authority.address,
    });
    it("accepts the one-time nonce setup, paid by the user", async () => {
      const ixs = await nonceSetupInstructions(rentRpc, user.address, ["entry", "protect"]);
      expect(ixs).toHaveLength(4);
      expect(checkSponsorPolicy(await wire([...budget(), ...ixs]), sponsor.address, user.address)).toMatchObject({ ok: true });
    });
    it("rejects nonce setup paid by anyone else", async () => {
      const ixs = await nonceSetupInstructions(rentRpc, other.address, ["entry"]);
      const wrap = getTransferSolInstruction({ source: user, destination: other.address, amount: 1n });
      const r = checkSponsorPolicy(await wire([...budget(), wrap, ...ixs], { signWith: [user, other] }), sponsor.address, user.address);
      expect(r.ok).toBe(false);
    });
    it("accepts a pre-signed entry that advances the user's own nonce first", async () => {
      const b64 = toNonceWire(await openIxs(), sponsor.address, await nonceOf());
      expect(checkSponsorPolicy(await signB64(b64), sponsor.address, user.address)).toMatchObject({ ok: true });
    });
    it("rejects advancing a nonce the user doesn't control", async () => {
      const b64 = toNonceWire(await openIxs(), sponsor.address, await nonceOf(other));
      const r = checkSponsorPolicy(await signB64(b64, [user, other]), sponsor.address, user.address);
      expect(r.ok).toBe(false);
    });
    it("rejects a nonce advance that isn't the first instruction", async () => {
      const adv = getAdvanceNonceAccountInstruction({ nonceAccount: other.address, nonceAuthority: user });
      const r = checkSponsorPolicy(await wire([...budget(), adv]), sponsor.address, user.address);
      expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("advanced first") });
    });
    it("rejects other system instructions such as nonce withdrawals", async () => {
      const w = getWithdrawNonceAccountInstruction({
        nonceAccount: other.address,
        recipientAccount: user.address,
        nonceAuthority: user,
        withdrawAmount: 1n,
      });
      const r = checkSponsorPolicy(await wire([...budget(), w]), sponsor.address, user.address);
      expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("not allowed") });
    });
  });
});

describe("Privy token verification", () => {
  let env: Env, priv: CryptoKey;
  beforeAll(async () => {
    const kp = await generateKeyPair("ES256", { extractable: true });
    priv = kp.privateKey as CryptoKey;
    env = { PRIVY_APP_ID: "app_test", PRIVY_VERIFICATION_KEY: await exportSPKI(kp.publicKey as CryptoKey) } as Env;
  });
  const token = (claims: Record<string, unknown>, aud = "app_test", iss = "privy.io") =>
    new SignJWT(claims).setProtectedHeader({ alg: "ES256" }).setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime("1h").sign(priv);

  it("accepts a valid token and returns the Privy user id", async () => {
    const r = await verifyPrivyToken(await token({ sub: "did:privy:abc", sid: "s1" }), env);
    expect(r.userId).toBe("did:privy:abc");
  });
  it("rejects the wrong audience or issuer", async () => {
    await expect(verifyPrivyToken(await token({ sub: "did:privy:abc" }, "other_app"), env)).rejects.toThrow();
    await expect(verifyPrivyToken(await token({ sub: "did:privy:abc" }, "app_test", "evil.io"), env)).rejects.toThrow();
  });
  it("rejects a token signed by another key", async () => {
    const other = await generateKeyPair("ES256");
    const t = await new SignJWT({ sub: "did:privy:abc" }).setProtectedHeader({ alg: "ES256" }).setIssuer("privy.io").setAudience("app_test").setExpirationTime("1h").sign(other.privateKey);
    await expect(verifyPrivyToken(t, env)).rejects.toThrow();
  });
  it("refuses when auth is not configured", async () => {
    await expect(verifyPrivyToken("x", {} as Env)).rejects.toThrow("auth not configured");
  });
});
