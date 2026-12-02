/* Builds practice scenarios from REAL history: scans the last 30 days of 15-minute Coinbase candles for SOL,
   ETH and BTC, finds the clearest example of each pattern, and writes src/scenarios.real.json
   (12h of history before "now", 6h of hidden future after it).
   Usage: pnpm --filter @easyperp/core scenarios */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PRODUCTS = { SOL: "SOL-USD", ETH: "ETH-USD", BTC: "BTC-USD" } as const;
type Sym = keyof typeof PRODUCTS;
const STEP = 900; // 15 minutes
const HIST = 48; // 12h
const FUT = 24; // 6h
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function candles(sym: Sym, days = 30): Promise<[number, number][]> {
  const out = new Map<number, number>();
  const end = Math.floor(Date.now() / 1000 / STEP) * STEP;
  for (let to = end; to > end - days * 86400; to -= 290 * STEP) {
    const from = to - 290 * STEP;
    const u = `https://api.exchange.coinbase.com/products/${PRODUCTS[sym]}/candles?granularity=${STEP}&start=${from}&end=${to}`;
    const rows = (await (await fetch(u, { headers: { "user-agent": "easyperp/0.1" } })).json()) as number[][];
    for (const r of rows) out.set(r[0]!, r[4]!);
    await sleep(400);
  }
  return [...out.entries()].sort((a, b) => a[0] - b[0]);
}

interface Pattern {
  id: string;
  title: string;
  lesson: string;
  score(p0: number, f: number[]): number; // > 0 = matches
}
const PATTERNS: Pattern[] = [
  {
    id: "dip", title: "Dip, then rally",
    lesson: "The dip came first. A tight exit closed the trade before the rally; waiting for the dip or a wider exit kept it.",
    score(p0, f) {
      const early = f.slice(1, 9), lo = Math.min(...early), end = f[FUT]!;
      const depth = (p0 - lo) / p0, rally = (end - p0) / p0;
      return depth >= 0.015 && rally >= 0.02 && early.indexOf(lo) < 8 ? depth + rally : 0;
    },
  },
  {
    id: "fake", title: "Fake breakout",
    lesson: "The breakout faded. Chasing the first push up lost money; a short or waiting for confirmation did better.",
    score(p0, f) {
      const hi = Math.max(...f.slice(1, 9)), late = Math.min(...f.slice(18, FUT + 1));
      const pop = (hi - p0) / p0, fade = (p0 - late) / p0;
      return pop >= 0.01 && fade >= 0.012 ? pop + fade : 0;
    },
  },
  {
    id: "trend", title: "Steady climb",
    lesson: "A clean trend. A tight exit was fine here because the price never came back to it.",
    score(p0, f) {
      const lo = Math.min(...f), end = f[FUT]!;
      const gain = (end - p0) / p0, dd = (p0 - lo) / p0;
      return gain >= 0.025 && dd <= 0.004 ? gain - dd * 4 : 0;
    },
  },
  {
    id: "dump", title: "Sell-off",
    lesson: "The price slid all session. Drawing down paid; any long drawn here would have hit its exit.",
    score(p0, f) {
      const hi = Math.max(...f), end = f[FUT]!;
      const drop = (p0 - end) / p0, bounce = (hi - p0) / p0;
      return drop >= 0.025 && bounce <= 0.004 ? drop - bounce * 4 : 0;
    },
  },
];

const data = {} as Record<Sym, [number, number][]>;
for (const s of Object.keys(PRODUCTS) as Sym[]) {
  data[s] = await candles(s);
  console.log(`${s}: ${data[s].length} candles`);
}

const picks: { pat: Pattern; sym: Sym; i: number; score: number }[] = [];
for (const pat of PATTERNS) {
  let best: (typeof picks)[number] | null = null;
  for (const sym of Object.keys(data) as Sym[]) {
    const c = data[sym];
    for (let i = HIST; i + FUT < c.length; i++) {
      // only use contiguous windows (no gaps)
      if (c[i + FUT]![0] - c[i - HIST]![0] !== (HIST + FUT) * STEP) continue;
      // no two scenarios from the same episode
      if (picks.some((p) => p.sym === sym && Math.abs(p.i - i) < HIST + FUT)) continue;
      const f = c.slice(i, i + FUT + 1).map((x) => x[1]);
      const sc = pat.score(f[0]!, f);
      // prefer variety: lightly penalise a market already picked
      const adj = sc * (picks.some((p) => p.sym === sym) ? 0.8 : 1);
      if (adj > 0 && (!best || adj > best.score)) best = { pat, sym, i, score: adj };
    }
  }
  if (best) picks.push(best);
  else console.warn(`no example of "${pat.title}" in the last 30 days`);
}

const fmt = (sec: number) =>
  `${new Date(sec * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}, ${new Date(sec * 1000).toISOString().slice(11, 16)} UTC`;
const out = picks.map(({ pat, sym, i }) => {
  const c = data[sym], t0 = c[i]![0], p0 = c[i]![1];
  const pts = (from: number, to: number) => c.slice(from, to).map(([t, p]) => [+((t - t0) / 3600).toFixed(2), p]);
  return { id: `${pat.id}-${sym.toLowerCase()}`, sym, title: pat.title, date: fmt(t0), price: p0, lesson: pat.lesson, hist: pts(i - HIST, i + 1), actual: pts(i, i + FUT + 1) };
});
const file = fileURLToPath(new URL("../src/scenarios.real.json", import.meta.url));
writeFileSync(file, `${JSON.stringify({ source: "Coinbase 15-minute candles", builtAt: new Date().toISOString(), scenarios: out })}\n`);
for (const s of out) console.log(`✓ ${s.title}: ${s.sym} from ${s.date} at $${s.price}`);
