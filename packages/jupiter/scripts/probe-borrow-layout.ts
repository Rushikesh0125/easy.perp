/* Probe live Jupiter Perps accounts to pin down what the funding-vault program needs:
   1. Byte offsets of the Position fields (the IDL says 210 bytes; live accounts are 216).
   2. Byte offset of fundingRateState.cumulativeInterestRate and lastUpdate inside Custody.
   3. Which custody's rate the position snapshot follows (position.custody or collateralCustody), for longs AND shorts.
   4. That borrow = (rate - snapshot) * sizeUsd / RATE_POWER(1e9) gives a sane hourly rate.
   Also saves raw account bytes as fixtures for the vault program's tests.
   Read-only. Usage: tsx scripts/probe-borrow-layout.ts [outDir] */
import { mkdirSync, writeFileSync } from "node:fs";
import { type Address, createSolanaRpc, fetchEncodedAccount, fetchEncodedAccounts } from "@solana/kit";
import { CUSTODY, PERPS_PROGRAM } from "../src/constants";
import { getCustodyDecoder } from "../src/generated/accounts/custody";
import { getPositionDecoder, getPositionSize, POSITION_DISCRIMINATOR } from "../src/generated/accounts/position";

const rpc = createSolanaRpc(process.env.RPC_URL || "https://api.mainnet-beta.solana.com");
const out = process.argv[2];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const u128le = (v: bigint) => {
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Number((v >> BigInt(8 * i)) & 0xffn);
  return b;
};
const find = (hay: Uint8Array, needle: Uint8Array) => {
  const h = hex(hay),
    n = hex(needle);
  const hits: number[] = [];
  for (let i = h.indexOf(n); i >= 0; i = h.indexOf(n, i + 2)) if (i % 2 === 0) hits.push(i / 2);
  return hits;
};

// 1. Custody layout from live bytes.
const custodies: Record<string, { addr: Address; data: Uint8Array; rate: bigint; last: bigint; rateOff: number }> = {};
for (const [sym, addr] of Object.entries(CUSTODY)) {
  const a = await fetchEncodedAccount(rpc, addr);
  if (!a.exists) continue;
  const data = new Uint8Array(a.data);
  const c = getCustodyDecoder().decode(data);
  const rate = c.fundingRateState.cumulativeInterestRate;
  const hits = find(data, u128le(rate));
  custodies[addr] = { addr, data, rate, last: c.fundingRateState.lastUpdate, rateOff: hits[0] ?? -1 };
  console.log(
    `custody ${sym.padEnd(4)} len=${data.length} cumRate=${rate} at offsets ${JSON.stringify(hits)} lastUpdate=${c.fundingRateState.lastUpdate} (${Math.round(Date.now() / 1000) - Number(c.fundingRateState.lastUpdate)}s ago) owner=${a.programAddress === PERPS_PROGRAM}`,
  );
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(`${out}/custody_${sym}.bin`, data);
    writeFileSync(`${out}/custody_${sym}.addr`, addr);
  }
  await sleep(300);
}

// 2. Find live positions (long and short) among recent transactions touching the SOL custody.
const disc = hex(POSITION_DISCRIMINATOR as Uint8Array);
const seen = new Set<string>();
let longs = 0,
  shorts = 0;
for (const sig of await rpc.getSignaturesForAddress(process.env.PROBE_CUSTODY === "USDC" ? CUSTODY.USDC : CUSTODY.SOL, { limit: 150 }).send()) {
  if (longs >= 2 && shorts >= 2) break;
  if (sig.err) continue;
  await sleep(350);
  const tx = await rpc
    .getTransaction(sig.signature, { maxSupportedTransactionVersion: 1 as 0, encoding: "json" })
    .send()
    .catch(() => null);
  if (!tx) continue;
  const m = tx.meta as any;
  const keys = [...tx.transaction.message.accountKeys, ...(m?.loadedAddresses?.writable ?? []), ...(m?.loadedAddresses?.readonly ?? [])] as Address[];
  for (const a of await fetchEncodedAccounts(rpc, keys.slice(0, 100))) {
    if (!a.exists || seen.has(a.address) || a.programAddress !== PERPS_PROGRAM) continue;
    const data = new Uint8Array(a.data);
    if (hex(data.slice(0, 8)) !== disc) continue;
    seen.add(a.address);
    const p = getPositionDecoder().decode(data.slice(0, getPositionSize()));
    if (p.sizeUsd === 0n) continue;
    const long = Number(p.side) === 1 || String(p.side).toLowerCase().includes("long");
    if (long ? longs >= 2 : shorts >= 2) continue;
    long ? longs++ : shorts++;
    const snapHits = find(data, u128le(p.cumulativeInterestSnapshot));
    const sizeHits = find(data, new Uint8Array(new BigUint64Array([p.sizeUsd]).buffer));
    const ownerHits = find(data, new Uint8Array(Buffer.from(bs58decode(p.owner))));
    const viaCustody = custodies[p.custody];
    const viaColl = custodies[p.collateralCustody];
    const nowS = Math.round(Date.now() / 1000);
    const hours = (nowS - Number(p.updateTime)) / 3600;
    const show = (label: string, c?: { rate: bigint }) => {
      if (!c) return `${label}: n/a`;
      const d = c.rate - p.cumulativeInterestSnapshot;
      const fee = Number((d * p.sizeUsd + 999_999_999n) / 1_000_000_000n) / 1e6;
      const hourly = hours > 0 ? Number(d) / 1e9 / hours : 0;
      return `${label}: delta=${d} fee=$${fee.toFixed(4)} => ${(hourly * 100).toFixed(5)}%/h`;
    };
    console.log(
      `\nposition ${a.address} ${long ? "LONG" : "SHORT"} len=${data.length} size=$${Number(p.sizeUsd) / 1e6} open=${p.openTime} update=${p.updateTime} (${hours.toFixed(1)}h ago)` +
        `\n  offsets: owner ${JSON.stringify(ownerHits)} sizeUsd ${JSON.stringify(sizeHits)} snapshot ${JSON.stringify(snapHits)} tail=${hex(data.slice(210))}` +
        `\n  custody==SOL? ${p.custody === CUSTODY.SOL} collateralCustody==USDC? ${p.collateralCustody === CUSTODY.USDC}` +
        `\n  ${show("via position.custody", viaCustody)}\n  ${show("via collateralCustody", viaColl)}`,
    );
    if (out) {
      writeFileSync(`${out}/position_${long ? "long" : "short"}_${long ? longs : shorts}.bin`, data);
      writeFileSync(`${out}/position_${long ? "long" : "short"}_${long ? longs : shorts}.addr`, a.address);
    }
  }
}

function bs58decode(s: string): Uint8Array {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of s) n = n * 58n + BigInt(A.indexOf(ch));
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of s) {
    if (ch !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}
