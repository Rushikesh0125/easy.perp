/* Durable nonces, so a wallet can sign a transaction now that we send later (a dip entry fires when the price gets
   there, maybe hours on). Each wallet gets two nonce accounts at addresses derived from its own key: one for the
   entry, one for the exit and target that follow it. The wallet is the base and the nonce authority, so no other
   key is needed to make or use them, and the rent stays the wallet's (it can withdraw it). */
import {
  type Address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createAddressWithSeed,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  type Nonce as NonceValue,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingDurableNonce,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import {
  fetchAllMaybeNonce,
  getCreateAccountWithSeedInstruction,
  getInitializeNonceAccountInstruction,
  getNonceSize,
  NonceState,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";
import type { Rpc } from "./rpc";

export const NONCE_SEEDS = { entry: "easyperp-entry", protect: "easyperp-protect" } as const;
export type NonceRole = keyof typeof NONCE_SEEDS;

export const nonceAddress = (owner: Address, role: NonceRole) =>
  createAddressWithSeed({ baseAddress: owner, programAddress: SYSTEM_PROGRAM_ADDRESS, seed: NONCE_SEEDS[role] });

export interface NonceInfo {
  address: Address;
  /** Current nonce value, null when the account isn't set up yet. */
  value: string | null;
}

/** Both nonce accounts of a wallet and their current values. */
export async function readNonces(rpc: Rpc, owner: Address): Promise<Record<NonceRole, NonceInfo>> {
  const [entry, protect] = await Promise.all([nonceAddress(owner, "entry"), nonceAddress(owner, "protect")]);
  const [a, b] = await fetchAllMaybeNonce(rpc, [entry, protect]);
  const val = (x: typeof a) =>
    x?.exists && x.data.state === NonceState.Initialized && x.data.authority === owner ? (x.data.blockhash as string) : null;
  return { entry: { address: entry, value: val(a) }, protect: { address: protect, value: val(b) } };
}

/** Instructions that make the nonce accounts the wallet doesn't have yet. The wallet pays the rent. */
export async function nonceSetupInstructions(rpc: Rpc, owner: Address, missing: NonceRole[]): Promise<Instruction[]> {
  if (!missing.length) return [];
  const space = getNonceSize();
  const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(space)).send();
  const payer = createNoopSigner(owner);
  const out: Instruction[] = [];
  for (const role of missing) {
    const nonceAccount = await nonceAddress(owner, role);
    out.push(
      getCreateAccountWithSeedInstruction({
        payer,
        newAccount: nonceAccount,
        base: owner,
        seed: NONCE_SEEDS[role],
        amount: rent,
        space,
        programAddress: SYSTEM_PROGRAM_ADDRESS,
      }),
      getInitializeNonceAccountInstruction({ nonceAccount, nonceAuthority: owner }),
    );
  }
  return out;
}

/** Unsigned v0 wire transaction that stays valid until the nonce moves on (it moves when this one lands). */
export function toNonceWire(
  ixs: Instruction[],
  feePayer: Address,
  nonce: { address: Address; value: string; authority: Address },
  cuLimit = 300_000,
) {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(feePayer), m),
    (m) =>
      setTransactionMessageLifetimeUsingDurableNonce(
        {
          nonce: nonce.value as NonceValue,
          nonceAccountAddress: nonce.address,
          nonceAuthorityAddress: nonce.authority,
        },
        m,
      ),
    (m) =>
      appendTransactionMessageInstructions(
        [
          getSetComputeUnitLimitInstruction({ units: cuLimit }),
          getSetComputeUnitPriceInstruction({ microLamports: 50_000n }),
          ...ixs,
        ],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}
