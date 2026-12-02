/* Phase 0, read-only: confirm the program and pool on mainnet and print live parameters per market.
   Usage: pnpm --filter @easyperp/jupiter read   (set RPC_URL for a private endpoint) */
import { fetchEncodedAccount } from "@solana/kit";
import { CUSTODY, JLP_POOL, MARKETS, PERPS_PROGRAM } from "../src/constants";
import { fetchAllCustody, fetchPool } from "../src/generated";
import { closeFee, hourlyBorrowRate, linearImpact, openFee, usd, utilization } from "../src/math";
import { makeRpc, rpcUrl } from "../src/rpc";

const rpc = makeRpc();
console.log(`RPC ${rpcUrl().replace(/api-key=[^&]+/, "api-key=…")}`);

const prog = await fetchEncodedAccount(rpc, PERPS_PROGRAM);
console.log(`Program ${PERPS_PROGRAM}: exists=${prog.exists} executable=${prog.exists && prog.executable}`);

const pool = await fetchPool(rpc, JLP_POOL);
console.log(`Pool ${JLP_POOL}: owner=${pool.programAddress} name="${pool.data.name}" custodies=${pool.data.custodies.length}`);
const listed = new Set(pool.data.custodies.map(String));
for (const [k, a] of Object.entries(CUSTODY)) if (!listed.has(a)) console.warn(`  ! ${k} custody ${a} is not in the pool's custody list`);

const custodies = await fetchAllCustody(rpc, Object.values(CUSTODY));
const bySym = Object.fromEntries(Object.keys(CUSTODY).map((k, i) => [k, custodies[i]!.data]));

// Prices from Jupiter's public price API (no key) for a USD sense check.
const mints = Object.values(bySym).map((c) => c.mint);
let prices: Record<string, { usdPrice: number }> = {};
try {
  prices = await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${mints.join(",")}`)).json();
} catch (e) {
  console.warn("price API unavailable", e);
}

const rows = [];
for (const sym of [...MARKETS, "USDC"] as const) {
  const c = bySym[sym]!;
  const price = prices[c.mint]?.usdPrice;
  rows.push({
    sym,
    mint: c.mint,
    price: price ? +price.toFixed(2) : "?",
    openFee: `${(openFee(c) * 100).toFixed(3)}%`,
    closeFee: `${(closeFee(c) * 100).toFixed(3)}%`,
    "borrow/h": `${(hourlyBorrowRate(c) * 100).toFixed(5)}%`,
    "borrow APR": `${(hourlyBorrowRate(c) * 8760 * 100).toFixed(2)}%`,
    util: `${(utilization(c) * 100).toFixed(1)}%`,
    "impact@$2k": `${(linearImpact(c, 2000) * 100).toFixed(4)}%`,
    maxLev: Number(c.pricing.maxLeverage) / 10_000,
    maxPosUsd: usd(c.maxPositionSizeUsd),
    "maxLongUsd": usd(c.pricing.maxGlobalLongSizes),
    "maxShortUsd": usd(c.pricing.maxGlobalShortSizes),
    oracle: c.dovesAgOracle,
    oracleAgeMax: c.oracle.maxPriceAgeSec,
  });
}
console.table(rows);
console.log(JSON.stringify({ at: new Date().toISOString(), markets: rows }, null, 2));
