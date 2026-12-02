/* Funding vault stress test: how does a pay-only funding vault perform across history, random conditions and
 * hypothetical shocks?
 *
 * The system: traders on easy.perp pay a builder fee per fill; stakers get a share. The vault pays traders' funding
 * up to a cap per market, for positions younger than the coverage window (stocks optionally not on weekends).
 * Traders keep funding paid to them. A circuit breaker pauses coverage when the vault falls below a share of its
 * starting size and resumes when it recovers.
 *
 * Markets: BTC, ETH, SOL + 8 Hyperliquid stock perps (AAPL, MSFT, GOOGL, AMZN, META, NVDA, TSLA, XYZ100).
 * Funding: Binance 8h (2020 → May 2023) then Hyperliquid hourly for crypto; Hyperliquid hourly for stocks since Nov
 * 2025. Before stocks existed, their funding is block-bootstrapped from their own history in week-long blocks that
 * keep the weekday pattern (weekend spikes stay on weekends).
 *
 * Three families of tests:
 *   1. Historical replay: every 180-day window since Sep 2020 (step 15 days), typical trader behaviour.
 *   2. Monte Carlo: random window + random behaviour (volume, hold time, long bias, crowding, stock share, vault
 *      size, how volume and holds react to hot funding, carry arbitrage appetite, staker runs).
 *   3. Hypothetical stress: manias, flash squeezes, weekend stock squeezes, volume droughts, carry farmers, runs.
 * Each family runs against several system designs. Results: concepts/funding-vault/stress.json (+ a console summary).
 *
 * Usage: tsx scripts/stress-vault.ts [--runs 3000]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
const RUNS = Number(arg("runs", "3000"));
const HOUR = 3_600_000;
const WIN_H = 180 * 24;
const VENUE_FEE_BPS = 4.5; // Hyperliquid taker fee, per fill
const SPREAD_BPS = 2;

const raw = JSON.parse(readFileSync(join(HERE, ".cache", "funding-long.json"), "utf8")) as {
  start: number;
  hours: number;
  coins: Record<string, { from: number; rates: number[] }>;
};

/* ---------- markets ---------- */
interface Mkt {
  c: string;
  tier: 0 | 1 | 2; // 0 crypto, 1 index & mega caps, 2 NVDA/TSLA
  stock: boolean;
  w: number; // weight within its group
}
const MARKETS: Mkt[] = [
  { c: "BTC", tier: 0, stock: false, w: 0.5 },
  { c: "ETH", tier: 0, stock: false, w: 0.3 },
  { c: "SOL", tier: 0, stock: false, w: 0.2 },
  { c: "XYZ100", tier: 1, stock: true, w: 0.2 },
  { c: "AAPL", tier: 1, stock: true, w: 0.1 },
  { c: "MSFT", tier: 1, stock: true, w: 0.08 },
  { c: "GOOGL", tier: 1, stock: true, w: 0.1 },
  { c: "AMZN", tier: 1, stock: true, w: 0.08 },
  { c: "META", tier: 1, stock: true, w: 0.09 },
  { c: "NVDA", tier: 2, stock: true, w: 0.18 },
  { c: "TSLA", tier: 2, stock: true, w: 0.17 },
];
const at = (c: string, g: number) => {
  const s = raw.coins[c]!;
  const i = g - s.from;
  return i >= 0 && i < s.rates.length ? s.rates[i]! : Number.NaN;
};
const weekendAt = (g: number) => {
  const d = new Date(raw.start + g * HOUR).getUTCDay();
  return d === 0 || d === 6;
};
const weekdayAt = (g: number) => new Date(raw.start + g * HOUR).getUTCDay();
const dateAt = (g: number) => new Date(raw.start + g * HOUR).toISOString().slice(0, 10);

/* ---------- seeded randomness ---------- */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}
const normal = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
const uni = (r: () => number, a: number, b: number) => a + (b - a) * r();
const logn = (r: () => number, median: number, sigma: number) => median * Math.exp(sigma * normal(r));

/* ---------- funding paths ---------- */
const STOCK_FROM = Math.max(...MARKETS.filter((m) => m.stock).map((m) => raw.coins[m.c]!.from)) + 24; // all stocks live
const LAST = raw.hours;
/** Funding for a 180-day window starting at global hour g0. Stocks before they existed: week blocks bootstrapped from
 *  their history, each block starting on the same weekday/hour as the target so weekends line up. */
function windowRates(g0: number, r: () => number): Float64Array[] {
  const out = MARKETS.map(() => new Float64Array(WIN_H));
  MARKETS.forEach((m, mi) => {
    for (let t = 0; t < WIN_H; t++) {
      const v = at(m.c, g0 + t);
      if (!m.stock || !Number.isNaN(v)) out[mi]![t] = Number.isNaN(v) ? at("ETH", g0 + t) : v;
    }
  });
  // Bootstrap stock weeks where real data is missing (same source week for all stocks, so they stay correlated).
  for (let t = 0; t < WIN_H; t += 168) {
    if (!Number.isNaN(at("NVDA", g0 + t)) && g0 + t >= STOCK_FROM) continue;
    const span = LAST - STOCK_FROM - 168 * 2;
    let src = STOCK_FROM + Math.floor(r() * span);
    // align weekday and hour with the target
    const want = ((g0 + t) % 168 + 168) % 168;
    src += ((want - (src % 168)) % 168 + 168) % 168;
    MARKETS.forEach((m, mi) => {
      if (!m.stock) return;
      for (let k = 0; k < 168 && t + k < WIN_H; k++) {
        const v = at(m.c, src + k);
        out[mi]![t + k] = Number.isNaN(v) ? 6.25e-6 : v;
      }
    });
  }
  return out;
}

/* ---------- system designs ---------- */
interface Design {
  id: string;
  name: string;
  what: string;
  feeBps: number;
  stakerShare: number;
  windowH: number;
  caps: [number, number, number]; // per year
  coverWeekends: boolean;
  breaker: number | null; // pause coverage below this share of the starting vault
  dynamicFee: boolean; // fee rises with hot crypto funding (up to 10 bps)
}
const BASE: Design = {
  id: "standard",
  name: "Standard",
  what: "5 bps fee, 70% to stakers, 24 h coverage, caps 30% crypto / 25% stocks, weekends covered, breaker at 30%",
  feeBps: 5,
  stakerShare: 0.7,
  windowH: 24,
  caps: [0.3, 0.25, 0.25],
  coverWeekends: true,
  breaker: 0.3,
  dynamicFee: false,
};
const DESIGNS: Design[] = [
  BASE,
  { ...BASE, id: "generous", name: "Generous", what: "7-day coverage, caps 50% / 40%", windowH: 168, caps: [0.5, 0.4, 0.4] },
  { ...BASE, id: "lean", name: "Lean fee", what: "3 bps fee instead of 5", feeBps: 3 },
  { ...BASE, id: "thin", name: "Thin fee", what: "1.5 bps fee: cheapest for traders", feeBps: 1.5 },
  {
    ...BASE,
    id: "dynamic",
    name: "Dynamic fee",
    what: "3 bps fee, rising toward 10 bps as 7-day crypto funding heats up",
    feeBps: 3,
    dynamicFee: true,
  },
  {
    ...BASE,
    id: "balanced",
    name: "Balanced",
    what: "2 bps fee, rising toward 10 bps as 7-day crypto funding heats up; otherwise Standard",
    feeBps: 2,
    dynamicFee: true,
  },
  { ...BASE, id: "nobreaker", name: "No breaker", what: "Standard without the circuit breaker", breaker: null },
];

/* ---------- trader behaviour ---------- */
interface Env {
  vol0: number; // new positions per day, $
  hold0: number; // median-ish hold, hours
  bias: number; // share long
  crowd: number; // extra crowding onto the paying side when funding is hot
  stockShare: number;
  tvlRatio: number; // vault size ÷ daily volume (days of volume)
  volBeta: number; // volume reaction to hot funding
  holdGamma: number; // holds lengthen when funding is hot (carrying is free)
  arb: number; // carry-arbitrage appetite, × normal open interest
  runFrac: number; // share of stakers who withdraw after a 15% drawdown
  volNoise: number;
}
const TYPICAL: Env = {
  vol0: 2e7,
  hold0: 12,
  bias: 0.62,
  crowd: 0.15,
  stockShare: 0.4,
  tvlRatio: 1,
  volBeta: 1,
  holdGamma: 0.3,
  arb: 0.5,
  runFrac: 0.2,
  volNoise: 0.15,
};
function randomEnv(r: () => number): Env {
  return {
    vol0: logn(r, 2e7, 0.8),
    hold0: Math.min(240, Math.max(1, logn(r, 12, 0.9))),
    bias: uni(r, 0.5, 0.75),
    crowd: uni(r, 0, 0.35),
    stockShare: uni(r, 0.15, 0.65),
    tvlRatio: Math.exp(uni(r, Math.log(0.5), Math.log(3))), // vault = 0.5 to 3 days of volume
    volBeta: uni(r, 0, 3),
    holdGamma: uni(r, 0, 1),
    arb: r() < 0.3 ? 0 : uni(r, 0, 3),
    runFrac: uni(r, 0, 0.6),
    volNoise: uni(r, 0.05, 0.35),
  };
}

/* ---------- shocks for hypothetical scenarios ---------- */
interface Shock {
  scale?: number; // multiply all funding
  scaleStocks?: number;
  addApr?: { from: number; to: number; apr: number; stocks?: boolean; crypto?: boolean }; // set funding to apr in [from,to) days
  weekendStockApr?: { weeks: number; apr: number };
  volMult?: { from: number; to: number; mult: number; holdMult?: number };
}
function applyShock(rates: Float64Array[], s: Shock, g0: number) {
  rates.forEach((arr, mi) => {
    const m = MARKETS[mi]!;
    for (let t = 0; t < arr.length; t++) {
      if (s.scale) arr[t]! *= s.scale;
      if (s.scaleStocks && m.stock) arr[t]! *= s.scaleStocks;
      if (s.addApr && t >= s.addApr.from * 24 && t < s.addApr.to * 24) {
        const hit = (m.stock && s.addApr.stocks !== false) || (!m.stock && s.addApr.crypto !== false);
        if (hit) arr[t] = s.addApr.apr / 8760;
      }
      if (s.weekendStockApr && m.stock && t < s.weekendStockApr.weeks * 168 && weekendAt(g0 + t)) arr[t] = s.weekendStockApr.apr / 8760;
    }
  });
}

/* ---------- one run ---------- */
interface Result {
  apr: number; // stakers' return, annualised (withdrawals count as returned)
  dd: number; // worst drawdown, share of peak
  ruin: boolean;
  pausedShare: number; // share of hours with coverage paused
  cover: number; // fees ÷ payouts
  free: number; // share of paying-side trader position-hours with no funding cost
  traderLeft: number; // funding traders still paid ÷ what they'd pay without the vault
  arbShare: number; // share of payouts that went to carry arbitrage
  payoutRatio: number; // funding paid ÷ stakers' fees (scale-free: < 1 means the vault earns)
  beFee: number; // builder fee (bps per fill) that would exactly cover the funding paid
  feePer1k: number; // builder fee a normal trader pays per $1,000 position (both fills)
  savedPer1k: number; // funding the vault paid for normal traders, per $1,000 position
  curve?: number[]; // daily balance ÷ start (only when asked)
}
function run(design: Design, env: Env, g0: number, seed: number, shock?: Shock, keepCurve = false): Result {
  const r = rng(seed);
  const rates = windowRates(g0, r);
  if (shock) applyShock(rates, shock, g0);
  const tvl0 = env.tvlRatio * env.vol0;
  let bal = tvl0,
    peak = tvl0,
    dd = 0,
    withdrawn = 0,
    paused = false,
    pausedH = 0,
    ruin = false,
    runAt = -1,
    runDone = false;
  let feeBase = 0; // Σ (fills × notional × staker share), so fee needed = paid ÷ feeBase
  let notional = 0, // Σ new positions (normal traders)
    traderFees = 0; // Σ builder fees normal traders paid (all of it, not just stakers' share)
  let rev = 0,
    paid = 0,
    arbPaid = 0,
    freeP = 0,
    payP = 0,
    left = 0,
    nov = 0;
  // trailing 7-day crypto funding (BTC) and 24h per market
  let hot = 0;
  const hotWin = 168;
  const trail24 = new Float64Array(MARKETS.length);
  let noise = 0;
  const curve: number[] = [];
  const caps = design.caps.map((c) => c / 8760);
  for (let t = 0; t < WIN_H; t++) {
    // hotness: trailing 7-day mean of BTC funding, per year
    hot += rates[0]![t]! / hotWin;
    if (t >= hotWin) hot -= rates[0]![t - hotWin]! / hotWin;
    const hotApr = hot * 8760 * (t < hotWin ? hotWin / (t + 1) : 1);
    const excess = Math.max(0, hotApr - 0.11);
    if (t % 24 === 0) noise = 0.8 * noise + env.volNoise * normal(r);
    let volMult = Math.min(10, Math.max(0.1, Math.exp(env.volBeta * excess + noise)));
    let holdMult = 1 + env.holdGamma * Math.min(2, excess / 0.5);
    if (shock?.volMult && t >= shock.volMult.from * 24 && t < shock.volMult.to * 24) {
      volMult *= shock.volMult.mult;
      holdMult *= shock.volMult.holdMult ?? 1;
    }
    const vol = env.vol0 * volMult;
    const hold = env.hold0 * holdMult;
    const covered = 1 - Math.exp(-design.windowH / hold);
    const fee = design.dynamicFee ? Math.min(10, design.feeBps + 14 * excess) : design.feeBps;
    const feeFrac = fee / 1e4;
    rev += 2 * feeFrac * (vol / 24) * design.stakerShare;
    feeBase += 2 * (vol / 24) * design.stakerShare;
    notional += vol / 24;
    traderFees += 2 * feeFrac * (vol / 24);
    let hourRev = 2 * feeFrac * (vol / 24) * design.stakerShare;
    let pay = 0;
    const weekend = weekendAt(g0 + t);
    MARKETS.forEach((m, mi) => {
      const w = m.stock ? env.stockShare * m.w : (1 - env.stockShare) * m.w;
      const oi = (vol * w * hold) / 24;
      const rate = rates[mi]![t]!;
      const a = Math.abs(rate);
      const apr = rate * 8760;
      const L = Math.min(0.95, Math.max(0.05, env.bias + env.crowd * Math.tanh(apr / 0.5)));
      const P = rate >= 0 ? L : 1 - L;
      const cap = paused || ruin || (m.stock && weekend && !design.coverWeekends) ? 0 : caps[m.tier]!;
      const v = oi * covered * P * Math.min(a, cap);
      pay += v;
      freeP += oi * P * covered * (a <= cap ? 1 : 0);
      payP += oi * P;
      left += oi * covered * P * Math.max(0, a - cap) + oi * (1 - covered) * P * a;
      nov += oi * P * a;
      // Carry arbitrage: hedge elsewhere, collect the vault's coverage for exactly the window.
      trail24[mi] = trail24[mi]! + (a - trail24[mi]!) / 24;
      if (env.arb > 0 && cap > 0) {
        const edge = Math.min(trail24[mi]!, cap) * design.windowH;
        const cost = (2 * (fee + VENUE_FEE_BPS) + SPREAD_BPS) / 1e4;
        if (edge > cost) {
          const arbOi = env.arb * oi * Math.min(1, (edge - cost) / cost);
          const av = arbOi * Math.min(a, cap);
          pay += av;
          arbPaid += av;
          hourRev += ((2 * feeFrac * arbOi) / design.windowH) * design.stakerShare;
          rev += ((2 * feeFrac * arbOi) / design.windowH) * design.stakerShare;
          feeBase += ((2 * arbOi) / design.windowH) * design.stakerShare;
        }
      }
    });
    paid += pay;
    bal += hourRev - pay;
    if (bal <= 0 && !ruin) {
      ruin = true;
      bal = 0;
    }
    if (paused || ruin) pausedH++;
    if (design.breaker != null && !ruin) {
      if (!paused && bal < design.breaker * tvl0) paused = true;
      else if (paused && bal > (design.breaker + 0.15) * tvl0) paused = false;
    }
    // Staker run: after a 15% drawdown, some stakers ask out; paid after a 7-day cooldown.
    if (bal > peak) peak = bal;
    const ddNow = peak > 0 ? (peak - bal) / peak : 0;
    if (ddNow > dd) dd = ddNow;
    if (!runDone && runAt < 0 && env.runFrac > 0 && ddNow > 0.15) runAt = t + 168;
    if (!runDone && runAt >= 0 && t === runAt) {
      const out = bal * env.runFrac;
      bal -= out;
      withdrawn += out;
      peak = bal;
      runDone = true;
    }
    if (keepCurve && t % 24 === 23) curve.push((bal + withdrawn) / tvl0);
  }
  return {
    apr: ((bal + withdrawn - tvl0) / tvl0) * (365 / 180),
    dd,
    ruin,
    pausedShare: pausedH / WIN_H,
    cover: paid > 0 ? rev / paid : 99,
    free: payP > 0 ? freeP / payP : 1,
    traderLeft: nov > 0 ? left / nov : 0,
    arbShare: paid > 0 ? arbPaid / paid : 0,
    payoutRatio: rev > 0 ? paid / rev : 0,
    beFee: feeBase > 0 ? (paid / feeBase) * 1e4 : 0,
    feePer1k: (traderFees / notional) * 1000,
    savedPer1k: ((paid - arbPaid) / notional) * 1000,
    curve: keepCurve ? curve : undefined,
  };
}

/* ---------- families ---------- */
const FIRST = Math.max(raw.coins.SOL!.from, 0) + 48;
const lastStart = LAST - WIN_H - 1;
const q = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))]!;
};
const summary = (rs: Result[]) => ({
  n: rs.length,
  apr: { p5: q(rs.map((x) => x.apr), 0.05), p25: q(rs.map((x) => x.apr), 0.25), p50: q(rs.map((x) => x.apr), 0.5), p75: q(rs.map((x) => x.apr), 0.75), p95: q(rs.map((x) => x.apr), 0.95) },
  dd: { p50: q(rs.map((x) => x.dd), 0.5), p95: q(rs.map((x) => x.dd), 0.95), max: Math.max(...rs.map((x) => x.dd)) },
  ruin: rs.filter((x) => x.ruin).length / rs.length,
  loss: rs.filter((x) => x.apr < 0).length / rs.length,
  paused: rs.reduce((s, x) => s + x.pausedShare, 0) / rs.length,
  pausedAny: rs.filter((x) => x.pausedShare > 0).length / rs.length,
  free: q(rs.map((x) => x.free), 0.5),
  freeP5: q(rs.map((x) => x.free), 0.05),
  traderLeft: q(rs.map((x) => x.traderLeft), 0.5),
  arbShare: q(rs.map((x) => x.arbShare), 0.5),
  cover: q(rs.map((x) => x.cover), 0.5),
  payout: { p50: q(rs.map((x) => x.payoutRatio), 0.5), p95: q(rs.map((x) => x.payoutRatio), 0.95), p99: q(rs.map((x) => x.payoutRatio), 0.99), over1: rs.filter((x) => x.payoutRatio > 1).length / rs.length },
  beFee: { p50: q(rs.map((x) => x.beFee), 0.5), p95: q(rs.map((x) => x.beFee), 0.95), p99: q(rs.map((x) => x.beFee), 0.99), max: Math.max(...rs.map((x) => x.beFee)) },
  feePer1k: q(rs.map((x) => x.feePer1k), 0.5),
  savedPer1k: q(rs.map((x) => x.savedPer1k), 0.5),
  savedPer1kP95: q(rs.map((x) => x.savedPer1k), 0.95),
});

const t0 = Date.now();
// 1. Historical replay
const historical: { design: string; windows: { start: string; end: string; btcApr: number; r: Result }[] }[] = [];
const starts: number[] = [];
for (let g = FIRST; g <= lastStart; g += 15 * 24) starts.push(g);
for (const d of DESIGNS) {
  historical.push({
    design: d.id,
    windows: starts.map((g, k) => {
      let s = 0;
      for (let t = 0; t < WIN_H; t++) s += at("BTC", g + t);
      const res = run(d, TYPICAL, g, 1000 + k, undefined, d.id === "standard");
      return { start: dateAt(g), end: dateAt(g + WIN_H), btcApr: (s / WIN_H) * 8760, r: res };
    }),
  });
}
console.log(`historical: ${starts.length} windows × ${DESIGNS.length} designs (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

// 2. Monte Carlo
const mcEnvs: { env: Env; g0: number; seed: number }[] = [];
{
  const r = rng(424242);
  for (let i = 0; i < RUNS; i++) mcEnvs.push({ env: randomEnv(r), g0: FIRST + Math.floor(r() * (lastStart - FIRST)), seed: 5000 + i });
}
const monte: Record<string, Result[]> = {};
for (const d of DESIGNS) monte[d.id] = mcEnvs.map((x) => run(d, x.env, x.g0, x.seed));
console.log(`monte carlo: ${RUNS} runs × ${DESIGNS.length} designs (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

// Sensitivity (standard design): rank correlation of each behaviour input with staker return.
function rankCorr(a: number[], b: number[]) {
  const rank = (v: number[]) => {
    const idx = v.map((x, i) => [x, i] as const).sort((p, q2) => p[0] - q2[0]);
    const rk = new Array<number>(v.length);
    idx.forEach(([, i], k) => (rk[i] = k));
    return rk;
  };
  const ra = rank(a),
    rb = rank(b),
    n = a.length;
  const ma = (n - 1) / 2;
  let num = 0,
    da = 0,
    db = 0;
  for (let i = 0; i < n; i++) {
    num += (ra[i]! - ma) * (rb[i]! - ma);
    da += (ra[i]! - ma) ** 2;
    db += (rb[i]! - ma) ** 2;
  }
  return num / Math.sqrt(da * db);
}
const stdRes = monte.standard!;
const windowHeat = mcEnvs.map((x) => {
  let s = 0;
  for (let t = 0; t < WIN_H; t += 6) s += at("BTC", x.g0 + t);
  return (s / (WIN_H / 6)) * 8760;
});
const SENS: [string, number[]][] = [
  ["Average hold time", mcEnvs.map((x) => x.env.hold0)],
  ["Crypto funding level in the window", windowHeat],
  ["Carry-arbitrage appetite", mcEnvs.map((x) => x.env.arb)],
  ["Vault size ÷ daily volume", mcEnvs.map((x) => x.env.tvlRatio)],
  ["Holds lengthen when funding is hot", mcEnvs.map((x) => x.env.holdGamma)],
  ["Crowding onto the paying side", mcEnvs.map((x) => x.env.crowd)],
  ["Share of traders long", mcEnvs.map((x) => x.env.bias)],
  ["Volume rises when funding is hot", mcEnvs.map((x) => x.env.volBeta)],
  ["Stock share of volume", mcEnvs.map((x) => x.env.stockShare)],
  ["Stakers who run after a drawdown", mcEnvs.map((x) => x.env.runFrac)],
];
// Correlate with the payout ratio (scale-free), flipped so that + means "helps the vault".
const sensitivity = SENS.map(([name, v]) => ({ name, corr: -rankCorr(v, stdRes.map((x) => x.payoutRatio)) })).sort(
  (a, b) => Math.abs(b.corr) - Math.abs(a.corr),
);
// Ruin map: hold time × window heat buckets, standard design.
const holdBins = [1, 4, 8, 16, 32, 64, 241];
const heatBins = [-1, 0.05, 0.1, 0.2, 0.35, 0.6];
const ruinMap = holdBins.slice(0, -1).map((h, i) =>
  heatBins.slice(0, -1).map((hb, j) => {
    const sel = mcEnvs
      .map((x, k) => ({ x, k }))
      .filter(({ x, k }) => x.env.hold0 >= h && x.env.hold0 < holdBins[i + 1]! && windowHeat[k]! >= hb && windowHeat[k]! < heatBins[j + 1]!);
    const rs = sel.map(({ k }) => stdRes[k]!);
    return {
      n: rs.length,
      loss: rs.length ? rs.filter((x) => x.apr < 0).length / rs.length : null,
      ruin: rs.length ? rs.filter((x) => x.ruin).length / rs.length : null,
      payout: rs.length ? q(rs.map((x) => x.payoutRatio), 0.5) : null,
      beFee: rs.length ? q(rs.map((x) => x.beFee), 0.95) : null,
    };
  }),
);

// 3. Hypothetical stress (typical behaviour unless the scenario changes it)
const g2021 = starts.reduce((best, g) => {
  let s = 0;
  for (let t = 0; t < WIN_H; t += 6) s += at("BTC", g + t);
  return s > best[0] ? [s, g] : best;
}, [-1e9, 0] as [number, number])[1];
const gCalm = lastStart;
const g2022 = starts.find((g) => dateAt(g) >= "2022-06-01") ?? FIRST;
const SCEN: { id: string; name: string; what: string; g0: number; env?: Partial<Env>; shock?: Shock }[] = [
  { id: "calm", name: "Recent calm", what: "The last 180 days, as they happened", g0: gCalm },
  { id: "mania", name: "2021 mania", what: `Replay of the hottest 180 days on record (from ${dateAt(g2021)}): BTC funding ~54% a year on average`, g0: g2021 },
  { id: "mania2x", name: "Mania × 2", what: "The 2021 window with every funding rate doubled", g0: g2021, shock: { scale: 2 } },
  { id: "bear", name: "2022 bear", what: "Replay from June 2022: negative funding, SOL down to −170% a year (shorts pay)", g0: g2022 },
  { id: "plateau", name: "Hot plateau", what: "Calm window, but every market sits at 150% a year for 60 days", g0: gCalm, shock: { addApr: { from: 30, to: 90, apr: 1.5 } } },
  { id: "squeeze", name: "Flash squeeze", what: "All markets at 500% a year for 3 days, crowding maxed", g0: gCalm, env: { crowd: 0.35, bias: 0.72 }, shock: { addApr: { from: 60, to: 63, apr: 5 } } },
  { id: "weekend", name: "Weekend stock squeezes", what: "Stocks at 800% a year every weekend for 8 weeks", g0: gCalm, env: { stockShare: 0.6 }, shock: { weekendStockApr: { weeks: 8, apr: 8 } } },
  { id: "drought", name: "Volume drought", what: "2021 mania, but new volume falls 80% for 90 days while holders stay 4× longer", g0: g2021, shock: { volMult: { from: 45, to: 135, mult: 0.2, holdMult: 4 } } },
  { id: "carry", name: "Carry farmers", what: "Crypto funding at 40% a year for 90 days and arbitrageurs 5× normal size", g0: gCalm, env: { arb: 5 }, shock: { addApr: { from: 30, to: 120, apr: 0.4, stocks: false } } },
  { id: "run", name: "Staker run", what: "2021 mania with half the stakers leaving after a 15% drawdown, and a thin vault (0.3 days of volume)", g0: g2021, env: { runFrac: 0.5, tvlRatio: 0.3 } },
  { id: "holders", name: "Long holders", what: "Calm window, but the average hold is 4 days and holds stretch when funding is hot", g0: gCalm, env: { hold0: 96, holdGamma: 1 } },
  { id: "perfect", name: "Perfect storm", what: "Mania × 1.5, 3-day holds, max crowding, 3× arbitrage, 50% staker run, thin vault", g0: g2021, env: { hold0: 72, crowd: 0.35, bias: 0.72, arb: 3, runFrac: 0.5, tvlRatio: 0.3 }, shock: { scale: 1.5 } },
];
const hypothetical = SCEN.map((s) => ({
  id: s.id,
  name: s.name,
  what: s.what,
  results: Object.fromEntries(DESIGNS.map((d) => [d.id, run(d, { ...TYPICAL, ...s.env }, s.g0, 777, s.shock, d.id === "standard")])),
}));
console.log(`hypothetical: ${SCEN.length} scenarios (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

/* ---------- output ---------- */
const out = {
  generated: new Date().toISOString(),
  data: {
    from: dateAt(FIRST),
    to: dateAt(LAST - 1),
    stocksFrom: dateAt(STOCK_FROM),
    note: "Crypto: Binance 8h funding to May 2023, then Hyperliquid hourly. Stocks: Hyperliquid hourly since Nov 2025, block-bootstrapped (week blocks, weekday-aligned) before that.",
  },
  runs: RUNS,
  designs: DESIGNS.map(({ id, name, what }) => ({ id, name, what })),
  typical: TYPICAL,
  historical: historical.map((h) => ({
    design: h.design,
    windows: h.windows.map((w) => ({ start: w.start, end: w.end, btcApr: w.btcApr, apr: w.r.apr, dd: w.r.dd, ruin: w.r.ruin, paused: w.r.pausedShare, free: w.r.free, curve: w.r.curve })),
    summary: summary(h.windows.map((w) => w.r)),
  })),
  monteCarlo: Object.fromEntries(DESIGNS.map((d) => [d.id, { summary: summary(monte[d.id]!), apr: monte[d.id]!.map((x) => +x.apr.toFixed(4)), dd: monte[d.id]!.map((x) => +x.dd.toFixed(4)) }])),
  sensitivity,
  ruinMap: { holdBins, heatBins, cells: ruinMap },
  hypothetical: hypothetical.map((h) => ({
    ...h,
    results: Object.fromEntries(Object.entries(h.results).map(([k, v]) => [k, { ...v, curve: v.curve?.map((x) => +x.toFixed(4)) }])),
  })),
};
const file = join(HERE, "..", "..", "..", "concepts", "funding-vault", "stress.json");
writeFileSync(file, JSON.stringify(out));

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
console.log("\nMonte Carlo: stakers' return/yr p5 / p50 / p95 · payout ratio p50 / p95 · break-even fee p95 · loss · ruin · dd p95 · paused · free · arb");
for (const d of DESIGNS) {
  const s = summary(monte[d.id]!);
  console.log(
    `  ${d.name.padEnd(12)} ${pct(s.apr.p5).padStart(5)} / ${pct(s.apr.p50).padStart(5)} / ${pct(s.apr.p95).padStart(5)} · payout ${pct(s.payout.p50)} / ${pct(s.payout.p95)} · be ${s.beFee.p95.toFixed(1)} bps · loss ${pct(s.loss)} · ruin ${pct(s.ruin)} · dd ${pct(s.dd.p95)} · paused ${pct(s.pausedAny)} · free ${pct(s.free)} · arb ${pct(s.arbShare)} · trader $${s.feePer1k.toFixed(2)} → $${s.savedPer1k.toFixed(2)}`,
  );
}
console.log("\nHistorical windows (standard): worst / median / best");
const hs = historical[0]!.windows;
const sorted = [...hs].sort((a, b) => a.r.apr - b.r.apr);
console.log(`  worst ${sorted[0]!.start} ${pct(sorted[0]!.r.apr)} · median ${pct(sorted[Math.floor(sorted.length / 2)]!.r.apr)} · best ${sorted[sorted.length - 1]!.start} ${pct(sorted[sorted.length - 1]!.r.apr)}`);
console.log("\nHypothetical (stakers' return per year by design)");
for (const h of hypothetical)
  console.log(`  ${h.name.padEnd(24)} ${DESIGNS.map((d) => `${d.name}: ${pct(h.results[d.id]!.apr)}${h.results[d.id]!.ruin ? " RUIN" : ""}`).join(" · ")}`);
console.log("\nSensitivity (rank correlation with stakers' return, standard design)");
for (const s of sensitivity) console.log(`  ${s.name.padEnd(36)} ${s.corr.toFixed(2)}`);
console.log(`\nWrote ${file} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
