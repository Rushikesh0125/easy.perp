/* Fee sponsorship. The user's wallet signs as owner; our fee-payer key co-signs ONLY if the transaction passes
   this policy. The main risk is a crafted transaction that spends the fee payer's SOL, so the fee payer must not
   appear in any instruction, only allowlisted programs may run, and compute price is capped. */
import { PERPS_PROGRAM } from "@easyperp/jupiter";
import { EMBER_PROGRAM, PHOENIX_PROGRAM } from "@easyperp/phoenix";
import { VAULT_PROGRAM } from "@easyperp/vault";
import {
  type Address,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type ReadonlyUint8Array,
} from "@solana/kit";

export const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111" as Address;
export const SYSTEM = "11111111111111111111111111111111" as Address;
export const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address;
export const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" as Address;

export const POLICY = {
  // The funding vault: its trader-side instructions (collect_fee, checkpoint_jup) never take the sponsor as an
  // account (checked below), and the trader pays the fee receipt's rent.
  // Phoenix and Ember (its USDC wrapper): every instruction we build for them signs as the user only.
  programs: new Set<string>([COMPUTE_BUDGET, SYSTEM, TOKEN, ATA, PERPS_PROGRAM, VAULT_PROGRAM, PHOENIX_PROGRAM, EMBER_PROGRAM]),
  maxCuPrice: 500_000n, // micro-lamports per CU (≈0.0003 SOL priority fee at 600k CU)
  maxCuLimit: 1_000_000, // exit + up to 4 targets ≈ 500k CU, with headroom
  maxInstructions: 12,
};

export type PolicyResult = { ok: true; owner: Address; signers: Address[] } | { ok: false; reason: string };

const u32 = (b: ReadonlyUint8Array, o: number) => b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24);
const u64 = (b: ReadonlyUint8Array, o: number) => {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[o + i]!);
  return v;
};

/** System program: SOL transfers from the user (wrapping), and the user's own durable nonces (a dip entry the
 *  wallet signs now and we send when the price gets there). Returns why it's refused, or null. */
function systemRule(kind: number, accounts: readonly { address: Address }[], index: number, user: Address): string | null {
  switch (kind) {
    case 2: // Transfer
      return accounts[0]?.address === user ? null : "SOL transfers must come from the user";
    case 3: // CreateAccountWithSeed: the user pays the nonce account's rent
      return accounts[0]?.address === user ? null : "new accounts must be paid for by the user";
    case 4: // AdvanceNonceAccount: only as the first instruction, on a nonce the user controls
      if (index !== 0) return "a nonce may only be advanced first";
      return accounts[2]?.address === user ? null : "the nonce must belong to the user";
    case 6: // InitializeNonceAccount
      return null;
    default:
      return "this system instruction is not allowed";
  }
}

/** Checks a wire transaction (base64-decoded bytes) against the sponsorship policy. */
export function checkSponsorPolicy(wire: Uint8Array, sponsor: Address, user: Address): PolicyResult {
  let tx: ReturnType<ReturnType<typeof getTransactionDecoder>["decode"]>;
  let compiled: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]>;
  try {
    tx = getTransactionDecoder().decode(wire);
    compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  } catch {
    return { ok: false, reason: "not a valid transaction" };
  }
  if ("addressTableLookups" in compiled && compiled.addressTableLookups?.length)
    return { ok: false, reason: "address lookup tables are not allowed" };
  let msg: ReturnType<typeof decompileTransactionMessage>;
  try {
    msg = decompileTransactionMessage(compiled);
  } catch {
    return { ok: false, reason: "could not decompile message" };
  }
  if (msg.feePayer.address !== sponsor) return { ok: false, reason: "fee payer must be the sponsor" };
  const signers = Object.keys(tx.signatures) as Address[];
  if (!signers.includes(user) || !tx.signatures[user])
    return { ok: false, reason: "the signed-in wallet must sign this transaction" };
  if (signers.some((s) => s !== sponsor && s !== user)) return { ok: false, reason: "unexpected extra signer" };
  if (msg.instructions.length > POLICY.maxInstructions) return { ok: false, reason: "too many instructions" };
  for (const [i, ix] of msg.instructions.entries()) {
    if (!POLICY.programs.has(ix.programAddress)) return { ok: false, reason: `program not allowed: ${ix.programAddress}` };
    if ((ix.accounts ?? []).some((a) => a.address === sponsor))
      return { ok: false, reason: "the sponsor may only pay the network fee" };
    const d = ix.data ?? new Uint8Array();
    if (ix.programAddress === COMPUTE_BUDGET) {
      if (d[0] === 3 && u64(d, 1) > POLICY.maxCuPrice) return { ok: false, reason: "compute unit price too high" };
      if (d[0] === 2 && u32(d, 1) > POLICY.maxCuLimit) return { ok: false, reason: "compute unit limit too high" };
    }
    if (ix.programAddress === SYSTEM) {
      const r = systemRule(u32(d, 0), ix.accounts ?? [], i, user);
      if (r) return { ok: false, reason: r };
    }
  }
  return { ok: true, owner: user, signers };
}
