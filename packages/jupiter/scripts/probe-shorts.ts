/* Which custody's cumulative interest does a SHORT position's snapshot follow: the asset custody (position.custody)
   or the USDC collateral custody? Lists SOL shorts with USDC collateral and compares both. Saves one as a fixture.
   Read-only. Usage: tsx scripts/probe-shorts.ts [fixtureDir] */
import { writeFileSync } from "node:fs";
import { createSolanaRpc, getBase58Decoder } from "@solana/kit";
import { CUSTODY, PERPS_PROGRAM } from "../src/constants";
import { getCustodyDecoder } from "../src/generated/accounts/custody";
import { getPositionDecoder, getPositionSize, POSITION_DISCRIMINATOR } from "../src/generated/accounts/position";

const rpc = createSolanaRpc(process.env.RPC_URL || "https://api.mainnet-beta.solana.com");
const out = process.argv[2];
const b58 = getBase58Decoder();
const res = await rpc
  .getProgramAccounts(PERPS_PROGRAM, {
    encoding: "base64",
    filters: [
      { memcmp: { offset: 0n, bytes: b58.decode(POSITION_DISCRIMINATOR) as never, encoding: "base58" } },
      { memcmp: { offset: 72n, bytes: CUSTODY.SOL as never, encoding: "base58" } },
      { memcmp: { offset: 104n, bytes: CUSTODY.USDC as never, encoding: "base58" } },
    ],
  })
  .send();
const now = Math.round(Date.now() / 1000);
const rate: Record<string, bigint> = {};
for (const k of ["SOL", "USDC"] as const) {
  const a = await rpc.getAccountInfo(CUSTODY[k], { encoding: "base64" }).send();
  rate[k] = getCustodyDecoder().decode(Buffer.from(a.value!.data[0], "base64")).fundingRateState.cumulativeInterestRate;
}
let n = 0;
for (const r of res) {
  const data = Buffer.from((r.account.data as unknown as [string])[0], "base64");
  const p = getPositionDecoder().decode(data.subarray(0, getPositionSize()));
  if (p.sizeUsd === 0n) continue;
  const hours = (now - Number(p.updateTime)) / 3600;
  if (hours < 2) continue;
  const show = (k: "SOL" | "USDC") => {
    const d = rate[k]! - p.cumulativeInterestSnapshot;
    return `${k}: delta=${d} => ${((Number(d) / 1e9 / hours) * 100).toFixed(5)}%/h`;
  };
  console.log(`short ${r.pubkey} side=${JSON.stringify(p.side)} size=$${Number(p.sizeUsd) / 1e6} ${hours.toFixed(1)}h since update | ${show("SOL")} | ${show("USDC")}`);
  if (out && n === 0) {
    writeFileSync(`${out}/position_short_1.bin`, data);
    writeFileSync(`${out}/position_short_1.addr`, String(r.pubkey));
  }
  if (++n >= 4) break;
}
console.log("SOL shorts with USDC collateral:", res.length);
