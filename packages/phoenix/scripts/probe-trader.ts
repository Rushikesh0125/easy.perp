/* Compare readAccountOnchain (chain only) with readAccount (Phoenix API) for one trader. Read-only.
   Usage: tsx scripts/probe-trader.ts [authority]   (RPC_OVERRIDE to read another RPC, e.g. a fork) */
import { readFileSync } from "node:fs";
import { readAccount, readAccountOnchain, readMarkets } from "../src/index";
const devVars = readFileSync(new URL("../../../apps/api/.dev.vars", import.meta.url), "utf8");
const RPC = process.env.RPC_OVERRIDE ?? /^RPC_URL=(.+)$/m.exec(devVars)?.[1]?.trim()!;
const who = process.argv[2] ?? "D4oyhJpW2FiGazJf1VcFmDGpB7U4XS5LFmoCuoZDyevJ";
const marks = await readMarkets(RPC);
const [chain, api] = await Promise.all([readAccountOnchain(RPC, who, marks), process.env.RPC_OVERRIDE ? null : readAccount(RPC, who)]);
const row = (a: any) => a && { coll: a.collateral.toFixed(2), eq: a.equity.toFixed(2), wd: a.withdrawable.toFixed(2), pos: a.positions.map((p: any) => `${p.dir} ${p.sym} ${p.size} @${p.entry.toFixed(2)} f${p.funding}`) };
console.log("chain", row(chain));
console.log("api  ", row(api));
