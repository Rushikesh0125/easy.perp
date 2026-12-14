/* Solana access for the API: RPC, fee payer, venue cache, and the one place signed transactions are relayed. */
import {
  type CloseEvent,
  closeEventsIn,
  type JsonTx,
  loadVenue,
  readPosition,
  requestPending,
  usd6,
  type Venue,
} from "@easyperp/jupiter";
import { USDC_MINT, usdcAta } from "@easyperp/vault";
import {
  type Address,
  address,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransaction,
  type Signature,
} from "@solana/kit";
import type { Env } from "../env";
import { confirmSponsorSlot, releaseSponsorSlot, reserveSponsorSlot } from "../limits";
import { checkSponsorPolicy } from "../sponsor";
import type { ChainView } from "./flow";
import { getPrices as displayPrices, tradePrices as freshPrices } from "./prices";

export const rpcOf = (env: Env) => createSolanaRpc(env.RPC_URL || "https://api.mainnet-beta.solana.com");

/** A wallet's USDC, in dollars. Sums all its USDC accounts where the RPC can list them; otherwise (a mainnet fork,
 *  whose upstream RPC may refuse the listing) reads the wallet's standard USDC account. */
export async function walletUsdcOf(env: Env, owner: Address): Promise<number> {
  const rpc = rpcOf(env);
  const ata = async () => {
    const b = await rpc
      .getTokenAccountBalance(await usdcAta(owner))
      .send()
      .catch(() => null); // no USDC account yet
    return Number(b?.value?.amount ?? 0) / 1e6;
  };
  if (env.NETWORK === "fork") return ata();
  try {
    const toks = await rpc.getTokenAccountsByOwner(owner, { mint: USDC_MINT }, { encoding: "jsonParsed" }).send();
    return toks.value.reduce((a, t) => a + Number((t.account.data as any).parsed.info.tokenAmount.uiAmount ?? 0), 0);
  } catch {
    return ata();
  }
}

let feePayer: { raw: string; signer: Awaited<ReturnType<typeof createKeyPairSignerFromBytes>> } | null = null;
export async function sponsorSigner(env: Env) {
  if (!env.FEE_PAYER_KEY) return null;
  if (feePayer?.raw !== env.FEE_PAYER_KEY)
    feePayer = {
      raw: env.FEE_PAYER_KEY,
      signer: await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(env.FEE_PAYER_KEY))),
    };
  return feePayer.signer;
}
/** The sponsor pays network fees when configured; otherwise the user's wallet does. */
export async function feePayerFor(env: Env, wallet: Address) {
  return (await sponsorSigner(env))?.address ?? wallet;
}

let venue: { at: number; v: Venue } | null = null;
export async function getVenue(env: Env) {
  if (!venue || Date.now() - venue.at > 30_000) venue = { at: Date.now(), v: await loadVenue(rpcOf(env)) };
  return venue.v;
}
/** Display prices (may fall back to the last good value). For anything that builds a trade, use tradePrices. */
export const getPrices = (_env: Env) => displayPrices();
/** Prices fetched in the last few seconds, or PriceUnavailable. Use these to build or validate trades. */
export const tradePrices = (_env: Env) => freshPrices();

export async function sha256hex(bytes: Uint8Array | ArrayBufferLike) {
  const d = await crypto.subtle.digest("SHA-256", bytes as ArrayBuffer);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function messageHashOfWire(b64: string) {
  const tx = getTransactionDecoder().decode(new Uint8Array(getBase64Encoder().encode(b64)));
  return sha256hex(new Uint8Array(tx.messageBytes));
}

/** Jupiter errors that mean its price feed is behind (StaleOraclePrice 6003, StalePullOraclePrice 6046, and the
 *  price-difference checks 6049/6055). Logged as hex custom error codes. */
const FEED_ERRORS = ["0x1773", "0x179e", "0x17a1", "0x17a7"];

/** What a refused simulation means for the user, in plain words. Nothing was sent in every case. */
export function simFailureMessage(logs: readonly string[] | null | undefined): string {
  const all = (logs ?? []).join(" ");
  if (/insufficient lamports/i.test(all))
    return "Your wallet needs a little SOL (about 0.002) to set this up. Add some and try again. Nothing was sent.";
  if (/insufficient funds/i.test(all)) return "There isn't enough USDC in your wallet for this. Nothing was sent.";
  if (FEED_ERRORS.some((c) => all.includes(`custom program error: ${c}`)))
    return "Prices are catching up right now, so nothing was sent. Try again in a minute.";
  return "This couldn't go through right now, so nothing was sent. Check your balance and try again.";
}

export type Relay =
  | { ok: true; signature: string }
  | { ok: false; status: 400 | 409 | 422 | 429; error: string; logs?: readonly string[] };

/** Relays a wallet-signed transaction, but only if its message is exactly the one we built (expectHash).
 *  This is the ONLY place the fee payer signs: never for a transaction the server didn't build.
 *  If sponsored, it also passes the sponsor policy and takes a slot from the sponsorship budget (atomic, see limits.ts). */
export async function relay(env: Env, userId: string, wallet: string, b64: string, expectHash: string | null): Promise<Relay> {
  let wire: Uint8Array;
  let tx: ReturnType<ReturnType<typeof getTransactionDecoder>["decode"]>;
  try {
    wire = new Uint8Array(getBase64Encoder().encode(b64));
    tx = getTransactionDecoder().decode(wire);
  } catch {
    return { ok: false, status: 400, error: "transaction must be a base64 Solana transaction" };
  }
  if (!expectHash || (await sha256hex(new Uint8Array(tx.messageBytes))) !== expectHash)
    return { ok: false, status: 409, error: "This order changed since we prepared it. Please start again; nothing was sent." };
  if (!tx.signatures[wallet as Address]) return { ok: false, status: 422, error: "Please approve it in your wallet first." };
  let out = tx;
  let slot: string | null = null;
  const s = await sponsorSigner(env);
  if (s) {
    const verdict = checkSponsorPolicy(wire, s.address, address(wallet));
    if (!verdict.ok) return { ok: false, status: 422, error: verdict.reason };
    const r = await reserveSponsorSlot(env, userId);
    if (!r.ok)
      return {
        ok: false,
        status: 429,
        error: r.reason === "user" ? "hourly limit reached; try again later" : "network fees are paused for now; try again later",
      };
    slot = r.slot;
    out = await partiallySignTransaction([s.keyPair], tx);
  }
  const b = getBase64EncodedWireTransaction(out);
  const rpc = rpcOf(env);
  try {
    const sim = await rpc.simulateTransaction(b, { encoding: "base64", sigVerify: true }).send();
    if (sim.value.err) {
      if (slot) await releaseSponsorSlot(env, slot);
      console.error(
        "relay: simulation rejected",
        JSON.stringify(sim.value.err, (_k, v) => (typeof v === "bigint" ? String(v) : v)),
        sim.value.logs?.slice(-8),
      );
      return {
        ok: false,
        status: 422,
        error: simFailureMessage(sim.value.logs),
        logs: sim.value.logs?.slice(-8),
      };
    }
  } catch (e) {
    if (slot) await releaseSponsorSlot(env, slot); // nothing was sent
    throw e;
  }
  // From here the transaction may land even if the call errors, so the slot stays used.
  const sig = await rpc.sendTransaction(b, { encoding: "base64", skipPreflight: true }).send();
  if (slot) await confirmSponsorSlot(env, slot, sig);
  return { ok: true, signature: sig };
}

/** The close of a position, read from Jupiter's own event in the position's latest transactions (newest first).
 *  null when it can't be found (RPC pruned, unexpected layout): callers fall back to an estimate. */
/** Accepts a wallet-signed transaction we will send LATER (a dip entry and the exit and target that follow it):
 *  same checks as relay (our exact message, the wallet's signature, the sponsor policy), plus an optional
 *  simulation now so a missing balance shows up while the user is still here. Nothing is signed or sent. */
export async function checkForLater(
  env: Env,
  wallet: string,
  b64: string,
  expectHash: string | null,
  simulate: boolean,
): Promise<{ ok: true } | Extract<Relay, { ok: false }>> {
  let wire: Uint8Array;
  let tx: ReturnType<ReturnType<typeof getTransactionDecoder>["decode"]>;
  try {
    wire = new Uint8Array(getBase64Encoder().encode(b64));
    tx = getTransactionDecoder().decode(wire);
  } catch {
    return { ok: false, status: 400, error: "transaction must be a base64 Solana transaction" };
  }
  if (!expectHash || (await sha256hex(new Uint8Array(tx.messageBytes))) !== expectHash)
    return { ok: false, status: 409, error: "This order changed since we prepared it. Please start again; nothing was sent." };
  if (!tx.signatures[wallet as Address]) return { ok: false, status: 422, error: "Please approve it in your wallet first." };
  const s = await sponsorSigner(env);
  if (s) {
    const verdict = checkSponsorPolicy(wire, s.address, address(wallet));
    if (!verdict.ok) return { ok: false, status: 422, error: verdict.reason };
  }
  if (!simulate) return { ok: true };
  const sim = await rpcOf(env)
    .simulateTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", sigVerify: false })
    .send();
  if (!sim.value.err) return { ok: true };
  return {
    ok: false,
    status: 422,
    error: simFailureMessage(sim.value.logs),
    logs: sim.value.logs?.slice(-8),
  };
}

export async function closeEvent(env: Env, position: string): Promise<(CloseEvent & { sig: string }) | null> {
  const rpc = rpcOf(env);
  const sigs = await rpc.getSignaturesForAddress(address(position), { limit: 6, commitment: "confirmed" }).send();
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await rpc
      .getTransaction(s.signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" })
      .send();
    if (!tx) continue;
    const evs = closeEventsIn(tx as unknown as JsonTx, position);
    const last = evs[evs.length - 1];
    if (last) return { ...last, sig: s.signature };
  }
  return null;
}

export function chainView(env: Env): ChainView {
  const rpc = rpcOf(env);
  return {
    async sigStatus(sig) {
      const r = await rpc.getSignatureStatuses([sig as Signature]).send();
      const st = r.value[0];
      if (!st) return "pending";
      if (st.err) return "err";
      return st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized" ? "ok" : "pending";
    },
    requestPending: (a) => requestPending(rpc, address(a)),
    async position(a) {
      const p = await readPosition(rpc, address(a));
      return p ? { size: usd6(p.sizeUsd), entry: usd6(p.price), coll: usd6(p.collateralUsd), pnl: usd6(p.realisedPnlUsd) } : null;
    },
  };
}
