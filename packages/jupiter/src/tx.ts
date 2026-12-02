/* Transaction assembly, simulation and (only when a human runs it) sending. */
import {
  appendTransactionMessageInstructions,
  type Base64EncodedWireTransaction,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type TransactionSigner,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import type { Rpc } from "./rpc";

export interface BuildOpts {
  /** Sponsor that pays the network fee; defaults to the owner. */
  feePayer: TransactionSigner;
  computeUnitPrice?: bigint;
  computeUnitLimit?: number;
}

export async function buildMessage(rpc: Rpc, ixs: Instruction[], o: BuildOpts) {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const budget = [
    getSetComputeUnitLimitInstruction({ units: o.computeUnitLimit ?? 400_000 }),
    getSetComputeUnitPriceInstruction({ microLamports: o.computeUnitPrice ?? 50_000n }),
  ];
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(o.feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions([...budget, ...ixs], m),
  );
}

/** Simulate without signatures (sigVerify off). Nothing is sent or committed. */
export async function simulate(rpc: Rpc, ixs: Instruction[], o: BuildOpts) {
  const msg = await buildMessage(rpc, ixs, o);
  const wire = getBase64EncodedWireTransaction(compileTransaction(msg)) as Base64EncodedWireTransaction;
  const { value } = await rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true })
    .send();
  return value;
}
