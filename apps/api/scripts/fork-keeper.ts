/* Fork keeper: stands in for Jupiter's off-chain keeper on a LOCAL MAINNET FORK (Surfpool), so the web app can trade
 * for real against the fork. Never point this at mainnet: it writes accounts with Surfpool cheatcodes.
 *
 * Every 2 seconds it:
 *   - funds wallets that signed in to the fork API (D1 users table): 0.05 SOL + $500 USDC, once each;
 *   - reads new transactions paid by the sponsor (every app transaction is sponsored) and executes the Jupiter
 *     requests they created, at the live Jupiter price:
 *       market increase → writes / grows the Position;  market decrease → closes it and pays the trader in USDC;
 *       trigger (exit / target) → kept, and fired when the live price crosses it;
 *   - then deletes each executed request, like the keeper closes it (its rent goes back to the trader).
 *
 * Usage: tsx scripts/fork-keeper.ts            (needs surfpool on :8899 and .e2e/crank.json as the sponsor key)
 *   On the test-network server (apps/fork) it runs bundled, with SPONSOR_ADDRESS (the fee payer's address: no key
 *   needed, it only watches) and FIXTURES_DIR; wallets are funded by the API there (src/fork.ts), not here.
 *        tsx scripts/fork-keeper.ts fund <wallet>   funds one wallet and exits */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CUSTODY,
  DOVES_PROGRAM,
  fetchMarketPrices,
  getCustodyDecoder,
  getPositionDecoder,
  getPositionRequestDecoder,
  getPositionSize,
  JLP_POOL,
  PERPS_PROGRAM,
  POSITION_REQUEST_DISCRIMINATOR,
  RequestChange,
  RequestType,
  Side,
} from "@easyperp/jupiter";
import { type Address, address, createKeyPairSignerFromBytes, createSolanaRpc, getProgramDerivedAddress } from "@solana/kit";

const HERE = dirname(fileURLToPath(import.meta.url));
const E2E = join(HERE, "..", ".e2e");
const FIXTURES = process.env.FIXTURES_DIR ?? join(HERE, "..", "..", "..", "onchain", "fixtures");
const D1_DIR = join(HERE, "..", ".wrangler", "fork", "v3", "d1", "miniflare-D1DatabaseObject");
const RPC_URL = process.env.FORK_RPC ?? "http://127.0.0.1:8899";
const API = process.env.FORK_API ?? "http://127.0.0.1:8787/api";
const USDC_MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const FEE = 0.0006; // Jupiter open / close fee
const rpc = createSolanaRpc(RPC_URL);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!/127\.0\.0\.1|localhost/.test(RPC_URL)) throw new Error(`refusing to run against a non-local RPC: ${RPC_URL}`);

/* ---------- fork cheatcodes ---------- */
async function cheat(method: string, params: unknown[]) {
  const r = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await r.json()) as { result?: unknown; error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
async function raw(addr: Address) {
  const a = await rpc.getAccountInfo(addr, { encoding: "base64" }).send();
  return a.value ? { data: Buffer.from(a.value.data[0], "base64"), lamports: Number(a.value.lamports) } : null;
}
const setAccount = (addr: Address, data: Buffer, owner: Address, lamports: number) =>
  cheat("surfnet_setAccount", [addr, { lamports, data: data.toString("hex"), owner }]);
const removeAccount = (addr: Address) =>
  cheat("surfnet_setAccount", [addr, { lamports: 0, data: "", owner: "11111111111111111111111111111111" }]);
async function addLamports(owner: Address, n: number) {
  const bal = Number((await rpc.getBalance(owner).send()).value);
  await cheat("surfnet_setAccount", [owner, { lamports: bal + n }]);
}
async function usdcOf(owner: Address) {
  const r = (await rpc.getTokenAccountsByOwner(owner, { mint: USDC_MINT }, { encoding: "jsonParsed" }).send()).value[0];
  return r ? Number((r.account.data as any).parsed.info.tokenAmount.amount) : 0;
}
const setUsdc = (owner: Address, units: number) =>
  cheat("surfnet_setTokenAccount", [owner, USDC_MINT, { amount: Math.max(0, Math.round(units)) }]);
async function chainNow() {
  const a = await raw(address("SysvarC1ock11111111111111111111111111111111"));
  return Number(a!.data.readBigInt64LE(32));
}
function addressBytes(a: Address) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of a) n = n * 58n + BigInt(A.indexOf(ch));
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

/* ---------- funding ---------- */
async function fund(wallet: Address) {
  await addLamports(wallet, 50_000_000);
  await setUsdc(wallet, (await usdcOf(wallet)) + 500_000_000);
  log(`funded ${wallet}: +0.05 SOL, +$500 USDC`);
}
if (process.argv[2] === "fund") {
  await fund(address(process.argv[3]!));
  process.exit(0);
}
const funded = new Set<string>();
const solChecked = new Map<string, number>();
/** On mainnet Jupiter's keeper returns each request's rent; this keeper deletes requests, so the rent is lost.
    Keep signed-in wallets above 0.01 SOL so rent for requests and stake accounts never runs out. */
async function topUpSol(wallet: Address) {
  const now = Date.now();
  if (now - (solChecked.get(wallet) ?? 0) < 20_000) return;
  solChecked.set(wallet, now);
  const { value } = await rpc.getBalance(wallet).send();
  if (value < 10_000_000n) {
    await addLamports(wallet, 50_000_000);
    log(`topped up ${wallet}: +0.05 SOL (rent)`);
  }
}
async function fundNewWallets() {
  if (!existsSync(D1_DIR)) return;
  const file = readdirSync(D1_DIR).find((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  if (!file) return;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(D1_DIR, file), { readOnly: true });
  try {
    const rows = db.prepare("SELECT wallet FROM users WHERE wallet IS NOT NULL").all() as { wallet: string }[];
    for (const { wallet } of rows) {
      await topUpSol(address(wallet));
      if (funded.has(wallet)) continue;
      funded.add(wallet);
      if ((await usdcOf(address(wallet))) < 50_000_000) await fund(address(wallet));
    }
  } finally {
    db.close();
  }
}

/* ---------- Jupiter keeper ---------- */
type Sym = "SOL" | "ETH" | "BTC";
const SYM_OF = new Map<string, Sym>((["SOL", "ETH", "BTC"] as Sym[]).map((s) => [CUSTODY[s], s]));
const DECIMALS: Record<string, number> = { [USDC_MINT]: 6, So11111111111111111111111111111111111111112: 9 };
const decodeRequest = (d: Buffer) => getPositionRequestDecoder().decode(d);
const decodePosition = (d: Buffer) => getPositionDecoder().decode(d.subarray(0, getPositionSize()));

let prices: Record<Sym, number> = { SOL: 0, ETH: 0, BTC: 0 };
const triggers = new Map<
  Address,
  { position: Address; owner: Address; price: number; above: boolean; createdAt: bigint }
>();

async function openOrGrow(req: ReturnType<typeof decodeRequest>) {
  const sym = SYM_OF.get(req.custody)!;
  const px = prices[sym];
  const long = req.side === Side.Long;
  const sizeUsd = Number(req.sizeUsdDelta) / 1e6;
  const dec = DECIMALS[req.mint] ?? 6;
  const inUsd = (Number(req.collateralDelta) / 10 ** dec) * (req.mint === USDC_MINT ? 1 : px);
  const collUsd = inUsd - sizeUsd * FEE; // the open fee comes out of collateral
  const existing = await raw(req.position);
  if (existing && decodePosition(existing.data).sizeUsd > 0n) {
    const p = decodePosition(existing.data);
    const oldSize = Number(p.sizeUsd) / 1e6;
    const entry = (oldSize + sizeUsd) / (oldSize / (Number(p.price) / 1e6) + sizeUsd / px); // size-weighted
    existing.data.writeBigUInt64LE(BigInt(Math.round(entry * 1e6)), 153);
    existing.data.writeBigUInt64LE(BigInt(Math.round((oldSize + sizeUsd) * 1e6)), 161);
    existing.data.writeBigUInt64LE(p.collateralUsd + BigInt(Math.round(collUsd * 1e6)), 169);
    existing.data.writeBigInt64LE(BigInt(await chainNow()), 144);
    await setAccount(req.position, existing.data, PERPS_PROGRAM, existing.lamports);
    log(`grew ${long ? "long" : "short"} ${sym} by $${sizeUsd.toFixed(2)} at $${px.toFixed(2)}`);
    return;
  }
  const now = await chainNow();
  const coll = long ? CUSTODY[sym] : CUSTODY.USDC;
  const d = existing?.data.length === 216 ? existing.data : Buffer.from(readFileSync(join(FIXTURES, "position_short_1.bin")));
  const put = (o: number, a: Address) => Buffer.from(addressBytes(a)).copy(d, o);
  put(8, req.owner);
  put(40, JLP_POOL);
  put(72, CUSTODY[sym]);
  put(104, coll);
  d.writeBigInt64LE(BigInt(now), 136);
  d.writeBigInt64LE(BigInt(now), 144);
  d.writeUInt8(long ? 1 : 2, 152);
  d.writeBigUInt64LE(BigInt(Math.round(px * 1e6)), 153);
  d.writeBigUInt64LE(BigInt(Math.round(sizeUsd * 1e6)), 161);
  d.writeBigUInt64LE(BigInt(Math.round(collUsd * 1e6)), 169);
  // realisedPnl carries over (the API measures the change from the value before the open).
  if (!existing) d.writeBigInt64LE(0n, 177);
  const [, bump] = await getProgramDerivedAddress({
    programAddress: PERPS_PROGRAM,
    seeds: [
      new TextEncoder().encode("position"),
      addressBytes(req.owner),
      addressBytes(JLP_POOL),
      addressBytes(CUSTODY[sym]),
      addressBytes(coll),
      Uint8Array.of(long ? 1 : 2),
    ],
  });
  d.writeUInt8(bump, 209);
  await setAccount(req.position, d, PERPS_PROGRAM, existing?.lamports ?? 2_394_240);
  log(`filled ${long ? "long" : "short"} ${sym} $${sizeUsd.toFixed(2)} (collateral $${collUsd.toFixed(2)}) at $${px.toFixed(2)}`);
}

/** Close the whole position at `px`, record the realised result and pay the trader (in USDC, for simplicity). */
async function close(position: Address, px: number, why: string) {
  const a = await raw(position);
  if (!a) return;
  const p = decodePosition(a.data);
  const size = Number(p.sizeUsd) / 1e6;
  if (size <= 0) return;
  const entry = Number(p.price) / 1e6;
  const g = p.side === Side.Long ? 1 : -1;
  const result = (size * g * (px - entry)) / entry - size * 2 * FEE; // price result − open and close fees
  const payout = Math.max(0, Number(p.collateralUsd) / 1e6 + size * FEE + result); // open fee already left collateral
  a.data.writeBigUInt64LE(0n, 161);
  a.data.writeBigUInt64LE(0n, 169);
  a.data.writeBigInt64LE(p.realisedPnlUsd + BigInt(Math.round(result * 1e6)), 177);
  a.data.writeBigInt64LE(BigInt(await chainNow()), 144);
  await setAccount(position, a.data, PERPS_PROGRAM, a.lamports);
  await setUsdc(p.owner, (await usdcOf(p.owner)) + payout * 1e6);
  // The keeper cancels the position's remaining exit / target requests once it is closed.
  for (const [k, t] of [...triggers])
    if (t.position === position) {
      triggers.delete(k);
      await finish(k, t.owner);
    }
  const sym = SYM_OF.get(p.custody) ?? "?";
  log(`closed ${g > 0 ? "long" : "short"} ${sym} at $${px.toFixed(2)} (${why}): net $${result.toFixed(4)}, paid $${payout.toFixed(2)}`);
}

async function finish(reqAddr: Address, owner: Address) {
  const r = await raw(reqAddr);
  await removeAccount(reqAddr);
  if (r) await addLamports(owner, r.lamports).catch(() => {}); // the keeper returns the request's rent
}

async function handleRequest(reqAddr: Address) {
  const a = await raw(reqAddr);
  if (!a || !a.data.subarray(0, 8).equals(Buffer.from(POSITION_REQUEST_DISCRIMINATOR))) return;
  const req = decodeRequest(a.data);
  if (!SYM_OF.has(req.custody)) return;
  if (req.requestType === RequestType.Trigger) {
    if (req.triggerPrice.__option === "Some" && !triggers.has(reqAddr)) {
      const price = Number(req.triggerPrice.value) / 1e6;
      const above = req.triggerAboveThreshold.__option === "Some" && req.triggerAboveThreshold.value;
      triggers.set(reqAddr, { position: req.position, owner: req.owner, price, above, createdAt: req.openTime });
      log(`watching trigger: close when price ${above ? "≥" : "≤"} $${price.toFixed(2)}`);
    }
    return;
  }
  if (req.requestChange === RequestChange.Increase) await openOrGrow(req);
  else if (req.requestChange === RequestChange.Decrease) await close(req.position, prices[SYM_OF.get(req.custody)!], "market close");
  await finish(reqAddr, req.owner);
}

async function fireTriggers() {
  for (const [reqAddr, t] of [...triggers]) {
    const a = await raw(reqAddr);
    if (!a) {
      triggers.delete(reqAddr);
      continue;
    }
    const pos = await raw(t.position);
    const p = pos ? decodePosition(pos.data) : null;
    // Position closed, or this trigger belongs to an earlier position at the same address: cancel it.
    if (!p || p.sizeUsd === 0n || t.createdAt < p.openTime) {
      // Position already closed: the keeper cancels leftover triggers.
      triggers.delete(reqAddr);
      await finish(reqAddr, t.owner);
      continue;
    }
    const px = prices[SYM_OF.get(p.custody)!];
    if (!(px > 0)) continue; // no live price yet
    if (t.above ? px >= t.price : px <= t.price) {
      await close(t.position, t.price, `trigger at $${t.price.toFixed(2)}`);
      await finish(reqAddr, t.owner);
    }
  }
}

/* ---------- oracles ---------- */
// Jupiter's program refuses trigger requests (exit / target) and closes when its oracle price is older than ~5 s.
// On a fork nothing updates the oracle accounts, so write the live price and the fork clock into them every tick.
// Layouts (probed on the fork): Doves "ag" price account: price u64 (1e-8) @168, publish time i64 @177.
// Custody's main oracle (type 2): price u64 (1e-8) @73, publish times i64 @93 and @101, EMA price u64 @109.
const CUSTODY_SYMS = ["SOL", "ETH", "BTC", "USDC"] as const;
let oracles: { sym: (typeof CUSTODY_SYMS)[number]; ag: Address; main: Address }[] = [];
async function refreshOracles() {
  if (!oracles.length)
    for (const sym of CUSTODY_SYMS) {
      const c = getCustodyDecoder().decode((await raw(CUSTODY[sym]))!.data);
      oracles.push({ sym, ag: c.dovesAgOracle, main: c.oracle.oracleAccount });
    }
  const now = BigInt(await chainNow());
  for (const o of oracles) {
    const px = o.sym === "USDC" ? 1 : prices[o.sym];
    if (!px) continue;
    const p8 = BigInt(Math.round(px * 1e8));
    const ag = await raw(o.ag);
    if (ag && ag.data.length >= 185) {
      ag.data.writeBigUInt64LE(p8, 168);
      ag.data.writeBigInt64LE(now, 177);
      await setAccount(o.ag, ag.data, DOVES_PROGRAM, ag.lamports);
    }
    const main = await rawWithOwner(o.main);
    if (main && main.data.length >= 117) {
      main.data.writeBigUInt64LE(p8, 73);
      main.data.writeBigInt64LE(now, 93);
      main.data.writeBigInt64LE(now, 101);
      main.data.writeBigUInt64LE(p8, 109);
      await setAccount(o.main, main.data, main.owner, main.lamports);
    }
  }
}
async function rawWithOwner(addr: Address) {
  const a = await rpc.getAccountInfo(addr, { encoding: "base64" }).send();
  return a.value ? { data: Buffer.from(a.value.data[0], "base64"), lamports: Number(a.value.lamports), owner: a.value.owner } : null;
}

/* ---------- main loop ---------- */
// One keeper at a time: two would execute every request twice (double fills, double payouts). Holding a local
// port is the lock; it is released automatically when the process exits, however it exits.
const { createServer } = await import("node:net");
await new Promise<void>((resolve) => {
  const lock = createServer();
  lock.once("error", () => {
    console.error("Another fork keeper is already running (port 8897 is held). Stop it first.");
    process.exit(1);
  });
  lock.listen(8897, "127.0.0.1", () => resolve());
});
const sponsor = process.env.SPONSOR_ADDRESS
  ? address(process.env.SPONSOR_ADDRESS)
  : (await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(join(E2E, "crank.json"), "utf8"))))).address;
const seen = new Set<string>();
log(`fork keeper on ${RPC_URL}, watching transactions paid by ${sponsor}`);
await cheat("surfnet_setAccount", [sponsor, { lamports: 5_000_000_000 }]).catch(() => {});
for (;;) {
  try {
    // Keep the last good price per market: a failed or partial fetch must never read as a price of 0 (that would
    // fire every stop below the market).
    // Prices come from the fork API (cached, with Coinbase / Binance fallbacks) so the keeper adds no load on
    // Jupiter's rate-limited price API; Jupiter directly only if the API is down.
    const fresh = await fetch(`${API}/prices`)
      .then((r) => (r.ok ? (r.json() as Promise<{ prices: Record<Sym, number> }>) : null))
      .then((j) => j?.prices ?? null)
      .catch(() => null)
      .then((p) => p ?? fetchMarketPrices().catch(() => null));
    if (fresh) for (const s of ["SOL", "ETH", "BTC"] as Sym[]) if (fresh[s] > 0) prices[s] = fresh[s];
    if (!(prices.SOL > 0 && prices.ETH > 0 && prices.BTC > 0)) throw new Error("no live prices yet; waiting");
    await refreshOracles();
    await fundNewWallets();
    const sigs = await rpc.getSignaturesForAddress(sponsor, { limit: 50 }).send();
    for (const s of [...sigs].reverse()) {
      if (seen.has(s.signature)) continue;
      seen.add(s.signature);
      if (s.err) continue;
      const tx = await rpc.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, encoding: "json" }).send();
      for (const k of (tx?.transaction.message.accountKeys ?? []) as Address[]) await handleRequest(k);
    }
    await fireTriggers();
  } catch (e) {
    log("tick failed:", (e as Error).message);
  }
  await sleep(2000);
}
