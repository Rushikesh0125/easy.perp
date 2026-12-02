/* Read-only check that the close-event decoder matches real mainnet Jupiter transactions:
   npx tsx scripts/probe-close-events.ts [rpcUrl] */
import { closeEventsIn, EVENT_IX_TAG, PERPS_PROGRAM } from "@easyperp/jupiter";
import { createSolanaRpc, getBase58Encoder } from "@solana/kit";

const rpc = createSolanaRpc(process.argv[2] ?? "https://api.mainnet-beta.solana.com");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b58 = getBase58Encoder();
let before: string | undefined;
let found = 0;
let seen = 0;
const names = new Map<string, number>();
for (let page = 0; page < 4 && found < 3; page++) {
  const sigs = await rpc.getSignaturesForAddress(PERPS_PROGRAM, { limit: 40, ...(before ? { before } : {}) } as never).send();
  before = sigs[sigs.length - 1]?.signature;
  for (const s of sigs) {
    if (s.err || found >= 3) continue;
    await sleep(700);
    // biome-ignore lint/suspicious/noExplicitAny: probe script
    const tx: any = await rpc.getTransaction(s.signature, { encoding: "json", maxSupportedTransactionVersion: 0 }).send().catch(() => null);
    if (!tx?.meta) continue;
    seen++;
    for (const l of tx.meta.logMessages ?? []) {
      const m = /Instruction: (\w+)/.exec(l);
      if (m) names.set(m[1]!, (names.get(m[1]!) ?? 0) + 1);
    }
    const keys: string[] = [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
    let events = 0;
    for (const g of tx.meta.innerInstructions ?? [])
      for (const ix of g.instructions)
        if (keys[ix.programIdIndex] === PERPS_PROGRAM) {
          const d = new Uint8Array(b58.encode(ix.data));
          if (EVENT_IX_TAG.every((x, i) => d[i] === x)) events++;
        }
    for (const k of new Set(keys)) {
      const evs = closeEventsIn(tx, k);
      if (evs.length) {
        found++;
        console.log(s.signature.slice(0, 16), JSON.stringify(evs[0]));
      }
    }
    if (events && !found) process.stdout.write(".");
  }
}
console.log("\n", { seen, found, instructions: Object.fromEntries(names) });
