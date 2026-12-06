/* Chart indicators, applied the way they are meant to be read. Pure, so the API and tests share it.
   - Settings follow the candle size (e.g. EMA 50/200 on daily candles, 20/50 intraday).
   - Every indicator is read against the market's regime (trending or sideways), because the most common
     misuse is reading a range signal in a trend (selling "overbought" RSI in an uptrend) or the reverse.
   - Marks point at the candles the reading refers to (divergences, crosses, squeezes).
   - judgeTrade says whether the indicator, read correctly, agrees with a drawn trade.
   The AI only rewords these facts; every number here is computed. */
import type { Candle } from "./history";

export type IndKind = "rsi" | "ema" | "bb" | "macd";
export const IND_KINDS: IndKind[] = ["rsi", "ema", "bb", "macd"];
export const IND_NAME: Record<IndKind, string> = {
  rsi: "RSI",
  ema: "Moving averages",
  bb: "Bollinger Bands",
  macd: "MACD",
};

/** One candle: start (unix seconds), open, high, low, close. */
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export type Regime = "up" | "down" | "range";
export type Tone = "g" | "r" | "n";

export interface IndPoint {
  t: number;
  v: number;
}
export interface IndLine {
  /** CSS hook: fast, slow, mid, upper, lower, rsi, macd, signal. */
  key: string;
  label: string;
  pts: IndPoint[];
}
export interface IndMark {
  t: number;
  v: number;
  pane: "price" | "sub";
  tone: Tone;
  /** Short chart label (at most ~14 characters). */
  label: string;
}
export interface IndLevel {
  v: number;
  label: string;
  /** zone = regime-adjusted level; std = the textbook level, shown faint for comparison. */
  kind: "zone" | "std" | "mid";
}

export interface IndResult {
  kind: IndKind;
  /** e.g. "RSI 14" or "EMA 20 / 50". */
  label: string;
  candleH: number;
  /** Why these settings for this candle size. */
  settingsWhy: string;
  pane: "price" | "sub";
  lines: IndLine[];
  /** MACD histogram. */
  bars?: IndPoint[];
  /** Bollinger fill between upper and lower. */
  fill?: { upper: IndPoint[]; lower: IndPoint[] };
  /** Sub-pane horizontal lines. */
  levels?: IndLevel[];
  /** Fixed sub-pane range (RSI is 0–100). */
  range?: [number, number];
  marks: IndMark[];
  regime: Regime;
  /** Numbers the reading uses (and the only numbers the AI may write). */
  facts: Record<string, number | string | boolean>;
}

export interface Reading {
  headline: string;
  /** What the indicator says right now, read for this regime. */
  read: string;
  /** The usual mistake with this indicator in exactly this situation. */
  mistake: string;
  /** How much this indicator deserves on this candle size and regime. */
  weight: "low" | "medium" | "high";
  /** The mistake and the correct use, each in a few words (for the visual card). */
  dont: string;
  do: string;
}

export interface Verdict {
  stance: "agrees" | "disagrees" | "mixed";
  /** 1–5. */
  strength: 1 | 2 | 3 | 4 | 5;
  label: string;
  line: string;
}

/* ---------- candles ---------- */

/** Candles (oldest first) grouped into bars of `sec` seconds, aligned to the epoch like exchange candles. */
export function barsFrom(candles: Candle[], sec: number): Bar[] {
  const out: Bar[] = [];
  for (const [t, c, o0, h0, l0] of candles) {
    const start = Math.floor(t / sec) * sec;
    const o = o0 ?? c,
      h = Math.max(h0 ?? c, o, c),
      l = Math.min(l0 ?? c, o, c);
    const b = out[out.length - 1];
    if (b && b.t === start) {
      b.h = Math.max(b.h, h);
      b.l = Math.min(b.l, l);
      b.c = c;
    } else out.push({ t: start, o, h, l, c });
  }
  return out;
}

/** The last bar closes at the live price (the chart's latest point). */
export function withLivePrice(bars: Bar[], price: number): Bar[] {
  if (!bars.length || !(price > 0)) return bars;
  const b = { ...bars[bars.length - 1]! };
  b.c = price;
  b.h = Math.max(b.h, price);
  b.l = Math.min(b.l, price);
  return [...bars.slice(0, -1), b];
}

/* ---------- math (NaN until warmed up) ---------- */

export function ema(xs: number[], n: number): number[] {
  const out = new Array<number>(xs.length).fill(Number.NaN);
  if (xs.length < n) return out;
  let e = xs.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out[n - 1] = e;
  const k = 2 / (n + 1);
  for (let i = n; i < xs.length; i++) {
    e = xs[i]! * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

export function sma(xs: number[], n: number): number[] {
  const out = new Array<number>(xs.length).fill(Number.NaN);
  let s = 0;
  for (let i = 0; i < xs.length; i++) {
    s += xs[i]!;
    if (i >= n) s -= xs[i - n]!;
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
}

/** Wilder's RSI. */
export function rsi(xs: number[], n = 14): number[] {
  const out = new Array<number>(xs.length).fill(Number.NaN);
  if (xs.length <= n) return out;
  let g = 0,
    l = 0;
  for (let i = 1; i <= n; i++) {
    const d = xs[i]! - xs[i - 1]!;
    if (d > 0) g += d;
    else l -= d;
  }
  g /= n;
  l /= n;
  const val = () => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  out[n] = val();
  for (let i = n + 1; i < xs.length; i++) {
    const d = xs[i]! - xs[i - 1]!;
    g = (g * (n - 1) + Math.max(0, d)) / n;
    l = (l * (n - 1) + Math.max(0, -d)) / n;
    out[i] = val();
  }
  return out;
}

export function bollinger(xs: number[], n = 20, k = 2) {
  const mid = sma(xs, n);
  const upper = mid.map(() => Number.NaN),
    lower = mid.map(() => Number.NaN);
  for (let i = n - 1; i < xs.length; i++) {
    const w = xs.slice(i - n + 1, i + 1),
      m = mid[i]!;
    const sd = Math.sqrt(w.reduce((a, x) => a + (x - m) ** 2, 0) / n);
    upper[i] = m + k * sd;
    lower[i] = m - k * sd;
  }
  return { mid, upper, lower };
}

export function macd(xs: number[], f = 12, s = 26, sig = 9) {
  const ef = ema(xs, f),
    es = ema(xs, s);
  const line = xs.map((_x, i) => ef[i]! - es[i]!);
  const first = line.findIndex((v) => Number.isFinite(v));
  const sigLine = new Array<number>(xs.length).fill(Number.NaN);
  if (first >= 0) {
    const tail = ema(line.slice(first), sig);
    for (let i = 0; i < tail.length; i++) sigLine[first + i] = tail[i]!;
  }
  return { line, signal: sigLine, hist: line.map((v, i) => v - sigLine[i]!) };
}

/** Kaufman efficiency ratio over `n` bars: 1 = straight line, near 0 = back and forth. */
export function efficiency(xs: number[], n = 20): number {
  if (xs.length <= n) return 0;
  const a = xs.length - 1 - n;
  let path = 0;
  for (let i = a + 1; i < xs.length; i++) path += Math.abs(xs[i]! - xs[i - 1]!);
  return path > 0 ? Math.abs(xs[xs.length - 1]! - xs[a]!) / path : 0;
}

/** Trending up, down, or sideways: direction from the 50 EMA and its slope, strength from efficiency. */
export function regimeOf(closes: number[]): { regime: Regime; er: number; slopePct: number } {
  const e = ema(closes, 50);
  const i = closes.length - 1,
    j = Math.max(0, i - 10);
  const er = efficiency(closes, 20);
  const slopePct = Number.isFinite(e[j]!) && Number.isFinite(e[i]!) ? ((e[i]! - e[j]!) / e[j]!) * 100 : 0;
  const c = closes[i]!;
  let regime: Regime = "range";
  if (er >= 0.3 && slopePct > 0 && c > e[i]!) regime = "up";
  else if (er >= 0.3 && slopePct < 0 && c < e[i]!) regime = "down";
  return { regime, er, slopePct };
}

/* ---------- helpers ---------- */

const r = (v: number, dp = 2) => Math.round(v * 10 ** dp) / 10 ** dp;
const fin = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);
/** Last `n` finite points of a series, with bar times. */
function pts(bars: Bar[], vs: number[], n: number): IndPoint[] {
  const out: IndPoint[] = [];
  for (let i = Math.max(0, bars.length - n); i < bars.length; i++) if (fin(vs[i])) out.push({ t: bars[i]!.t, v: vs[i]! });
  return out;
}
/** Index of each sign change of a−b in the last `look` bars: +1 = a crossed above b. */
function crosses(a: number[], b: number[], look: number): { i: number; dir: 1 | -1 }[] {
  const out: { i: number; dir: 1 | -1 }[] = [];
  for (let i = Math.max(1, a.length - look); i < a.length; i++) {
    const p = a[i - 1]! - b[i - 1]!,
      q = a[i]! - b[i]!;
    if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
    if (p <= 0 && q > 0) out.push({ i, dir: 1 });
    else if (p >= 0 && q < 0) out.push({ i, dir: -1 });
  }
  return out;
}
/** Swing highs/lows: a bar higher (lower) than `k` bars each side. The last `k` bars cannot confirm. */
function pivots(xs: number[], from: number, k: number, hi: boolean): number[] {
  const out: number[] = [];
  for (let i = Math.max(k, from); i < xs.length - k; i++) {
    let ok = true;
    for (let d = 1; d <= k && ok; d++)
      ok = hi ? xs[i]! >= xs[i - d]! && xs[i]! > xs[i + d]! : xs[i]! <= xs[i - d]! && xs[i]! < xs[i + d]!;
    if (ok) out.push(i);
  }
  return out;
}
/** Regular divergence between price and an oscillator over the last `look` bars. */
function divergence(bars: Bar[], osc: number[], look = 40): { kind: "bearish" | "bullish"; i: number; j: number } | null {
  const from = bars.length - look;
  const hs = pivots(
    bars.map((b) => b.h),
    from,
    3,
    true,
  ).filter((i) => fin(osc[i]));
  const ls = pivots(
    bars.map((b) => b.l),
    from,
    3,
    false,
  ).filter((i) => fin(osc[i]));
  const bear =
    hs.length >= 2 && bars[hs.at(-1)!]!.h > bars[hs.at(-2)!]!.h && osc[hs.at(-1)!]! < osc[hs.at(-2)!]!
      ? { kind: "bearish" as const, i: hs.at(-2)!, j: hs.at(-1)! }
      : null;
  const bull =
    ls.length >= 2 && bars[ls.at(-1)!]!.l < bars[ls.at(-2)!]!.l && osc[ls.at(-1)!]! > osc[ls.at(-2)!]!
      ? { kind: "bullish" as const, i: ls.at(-2)!, j: ls.at(-1)! }
      : null;
  if (bear && bull) return bear.j > bull.j ? bear : bull;
  return bear ?? bull;
}

export function tfLabel(candleH: number) {
  return candleH < 1 ? `${Math.round(candleH * 60)}m` : candleH < 24 ? `${candleH}h` : `${candleH / 24}d`;
}
const REGIME_WORD: Record<Regime, string> = { up: "uptrend", down: "downtrend", range: "sideways" };

/* ---------- indicators ---------- */

/** How many bars to send for drawing (the chart shows 64; a few extra cover a wide phone window). */
const SHOW = 80;

/** Compute an indicator on bars (oldest first) of `candleH` hours. Needs ~100+ bars to be warmed up. */
export function computeIndicator(kind: IndKind, bars: Bar[], candleH: number, dp = 2): IndResult | null {
  if (bars.length < 60) return null;
  const closes = bars.map((b) => b.c);
  const last = bars.length - 1;
  const { regime, er, slopePct } = regimeOf(closes);
  const base = {
    indicator: IND_NAME[kind],
    candle_size: tfLabel(candleH),
    regime: REGIME_WORD[regime],
    trend_efficiency_pct: r(er * 100, 0),
    trend_slope_pct: r(slopePct, 2),
    price: r(closes[last]!, dp),
  };
  const ago = (i: number) => last - i;

  if (kind === "rsi") {
    const n = 14;
    const v = rsi(closes, n);
    // Range rules: uptrends tend to hold RSI 40–80, downtrends 20–60. 70/30 is for sideways markets.
    const [lo, hi] = regime === "up" ? [40, 80] : regime === "down" ? [20, 60] : [30, 70];
    const marks: IndMark[] = [];
    const div = divergence(bars, v);
    if (div)
      marks.push(
        {
          t: bars[div.j]!.t,
          v: v[div.j]!,
          pane: "sub",
          tone: div.kind === "bearish" ? "r" : "g",
          label: `${div.kind === "bearish" ? "Bear" : "Bull"} div.`,
        },
        {
          t: bars[div.j]!.t,
          v: div.kind === "bearish" ? bars[div.j]!.h : bars[div.j]!.l,
          pane: "price",
          tone: div.kind === "bearish" ? "r" : "g",
          label: div.kind === "bearish" ? "Higher high" : "Lower low",
        },
      );
    // Zone entries in the last 30 bars (latest 3).
    const zone: IndMark[] = [];
    for (let i = last - 30; i <= last; i++) {
      const a = v[i - 1]!,
        b = v[i]!;
      if (!fin(a) || !fin(b)) continue;
      if (a < hi && b >= hi)
        zone.push({
          t: bars[i]!.t,
          v: b,
          pane: "sub",
          tone: regime === "up" ? "n" : "r",
          label: regime === "up" ? "Strong" : "Stretched",
        });
      if (a > lo && b <= lo)
        zone.push({
          t: bars[i]!.t,
          v: b,
          pane: "sub",
          tone: regime === "down" ? "n" : "g",
          label: regime === "down" ? "Weak" : "Washed out",
        });
    }
    marks.push(...zone.slice(-3));
    const now = v[last]!;
    return {
      kind,
      label: `RSI ${n}`,
      candleH,
      settingsWhy: `${n} candles is the standard look-back and works on any candle size; what changes with the trend is where "too high" and "too low" sit.`,
      pane: "sub",
      lines: [{ key: "rsi", label: `RSI ${n}`, pts: pts(bars, v, SHOW) }],
      levels: [
        { v: hi, label: String(hi), kind: "zone" },
        { v: lo, label: String(lo), kind: "zone" },
        ...(hi !== 70 ? [{ v: 70, label: "70", kind: "std" as const }] : []),
        ...(lo !== 30 ? [{ v: 30, label: "30", kind: "std" as const }] : []),
        { v: 50, label: "50", kind: "mid" },
      ],
      range: [0, 100],
      marks,
      regime,
      facts: {
        ...base,
        period: n,
        rsi_now: r(now, 0),
        rsi_5_candles_ago: r(v[last - 5]!, 0),
        zone_upper: hi,
        zone_lower: lo,
        textbook_upper: 70,
        textbook_lower: 30,
        divergence: div ? div.kind : "none",
        ...(div ? { candles_since_divergence: ago(div.j) } : {}),
      },
    };
  }

  if (kind === "ema") {
    const [nf, ns] = candleH >= 24 ? [50, 200] : [20, 50];
    const f = ema(closes, nf),
      s = ema(closes, ns);
    const xs = crosses(f, s, 60);
    const marks: IndMark[] = xs.slice(-3).map((x, k, arr) => {
      const next = arr[k + 1];
      const whipsaw = !!next && next.i - x.i <= 8;
      return {
        t: bars[x.i]!.t,
        v: f[x.i]!,
        pane: "price" as const,
        tone: whipsaw ? ("n" as const) : x.dir > 0 ? ("g" as const) : ("r" as const),
        label: whipsaw ? "Whipsaw" : x.dir > 0 ? "Bull cross" : "Bear cross",
      };
    });
    const lc = xs.at(-1);
    return {
      kind,
      label: `EMA ${nf} / ${ns}`,
      candleH,
      settingsWhy:
        candleH >= 24
          ? `On daily candles the 50 and 200 are the averages most traders watch, so they matter as levels.`
          : `On ${tfLabel(candleH)} candles 20 and 50 react fast enough; a 200 would lag by days and hardly move.`,
      pane: "price",
      lines: [
        { key: "fast", label: `EMA ${nf}`, pts: pts(bars, f, SHOW) },
        { key: "slow", label: `EMA ${ns}`, pts: pts(bars, s, SHOW) },
      ],
      marks,
      regime,
      facts: {
        ...base,
        fast_period: nf,
        slow_period: ns,
        ema_fast: r(f[last]!, dp),
        ema_slow: r(s[last]!, dp),
        fast_above_slow: f[last]! > s[last]!,
        price_vs_fast_pct: r(((closes[last]! - f[last]!) / f[last]!) * 100, 2),
        crosses_last_60_candles: xs.length,
        last_cross: lc ? (lc.dir > 0 ? "bullish" : "bearish") : "none",
        ...(lc ? { candles_since_cross: ago(lc.i) } : {}),
      },
    };
  }

  if (kind === "bb") {
    const n = 20,
      k = 2;
    const { mid, upper, lower } = bollinger(closes, n, k);
    const bw = mid.map((m, i) => ((upper[i]! - lower[i]!) / m) * 100);
    const recent = bw.slice(-100).filter(fin);
    const rank = recent.length ? (recent.filter((x) => x <= bw[last]!).length / recent.length) * 100 : 50;
    const squeeze = rank <= 15;
    const marks: IndMark[] = [];
    const outs: IndMark[] = [];
    for (let i = last - 30; i <= last; i++) {
      if (closes[i]! > upper[i]!)
        outs.push({
          t: bars[i]!.t,
          v: bars[i]!.h,
          pane: "price",
          tone: regime === "up" ? "n" : "r",
          label: regime === "up" ? "Band walk" : "Above band",
        });
      else if (closes[i]! < lower[i]!)
        outs.push({
          t: bars[i]!.t,
          v: bars[i]!.l,
          pane: "price",
          tone: regime === "down" ? "n" : "g",
          label: regime === "down" ? "Band walk" : "Below band",
        });
    }
    // Keep marks apart: one per run of consecutive closes outside.
    let prevT = -Infinity;
    for (const m of outs) {
      if (m.t - prevT > candleH * 3600 * 1.5) marks.push(m);
      prevT = m.t;
    }
    marks.splice(0, Math.max(0, marks.length - 3));
    if (squeeze) marks.push({ t: bars[last]!.t, v: lower[last]!, pane: "price", tone: "n", label: "Squeeze" });
    const outUp = closes.slice(-10).filter((c, j) => c > upper[last - 9 + j]!).length;
    const outDn = closes.slice(-10).filter((c, j) => c < lower[last - 9 + j]!).length;
    return {
      kind,
      label: `BB ${n}, ${k}σ`,
      candleH,
      settingsWhy: `20 candles and 2 standard deviations is the standard; the bands then hold about 9 in 10 closes in a calm market.`,
      pane: "price",
      lines: [
        { key: "upper", label: "Upper", pts: pts(bars, upper, SHOW) },
        { key: "mid", label: `SMA ${n}`, pts: pts(bars, mid, SHOW) },
        { key: "lower", label: "Lower", pts: pts(bars, lower, SHOW) },
      ],
      fill: { upper: pts(bars, upper, SHOW), lower: pts(bars, lower, SHOW) },
      marks,
      regime,
      facts: {
        ...base,
        period: n,
        deviations: k,
        upper: r(upper[last]!, dp),
        middle: r(mid[last]!, dp),
        lower: r(lower[last]!, dp),
        percent_b: r(((closes[last]! - lower[last]!) / (upper[last]! - lower[last]!)) * 100, 0),
        bandwidth_pct: r(bw[last]!, 2),
        bandwidth_rank_pct: r(rank, 0),
        squeeze,
        closes_above_upper_last_10: outUp,
        closes_below_lower_last_10: outDn,
      },
    };
  }

  // MACD
  const [fp, sp, gp] = [12, 26, 9];
  const { line, signal, hist } = macd(closes, fp, sp, gp);
  const xs = crosses(line, signal, 40);
  const div = divergence(bars, hist);
  const marks: IndMark[] = xs.slice(-3).map((x) => {
    // A cross on the wrong side of zero goes against the bigger trend: weaker.
    const counter = (x.dir > 0 && line[x.i]! < 0) || (x.dir < 0 && line[x.i]! > 0);
    return {
      t: bars[x.i]!.t,
      v: line[x.i]!,
      pane: "sub" as const,
      tone: x.dir > 0 ? ("g" as const) : ("r" as const),
      label: `${x.dir > 0 ? "Bull" : "Bear"}${counter ? " (weak)" : " cross"}`,
    };
  });
  if (div)
    marks.push({
      t: bars[div.j]!.t,
      v: div.kind === "bearish" ? bars[div.j]!.h : bars[div.j]!.l,
      pane: "price",
      tone: div.kind === "bearish" ? "r" : "g",
      label: `${div.kind === "bearish" ? "Bear" : "Bull"} div.`,
    });
  const lc = xs.at(-1);
  return {
    kind,
    label: `MACD ${fp} ${sp} ${gp}`,
    candleH,
    settingsWhy:
      candleH < 1
        ? `12/26/9 is the standard. On ${tfLabel(candleH)} candles it covers only a few hours, so it flips often.`
        : `12/26/9 is the standard; on ${tfLabel(candleH)} candles it follows swings of a few days.`,
    pane: "sub",
    lines: [
      { key: "macd", label: "MACD", pts: pts(bars, line, SHOW) },
      { key: "signal", label: "Signal", pts: pts(bars, signal, SHOW) },
    ],
    bars: pts(bars, hist, SHOW),
    levels: [{ v: 0, label: "0", kind: "mid" }],
    marks,
    regime,
    facts: {
      ...base,
      fast_period: fp,
      slow_period: sp,
      signal_period: gp,
      macd: r(line[last]!, dp + 1),
      signal: r(signal[last]!, dp + 1),
      histogram: r(hist[last]!, dp + 1),
      histogram_growing: Math.abs(hist[last]!) > Math.abs(hist[last - 1]!),
      above_zero: line[last]! > 0,
      crosses_last_40_candles: xs.length,
      last_cross: lc ? (lc.dir > 0 ? "bullish" : "bearish") : "none",
      ...(lc ? { candles_since_cross: ago(lc.i) } : {}),
      divergence: div ? div.kind : "none",
      ...(div ? { candles_since_divergence: ago(div.j) } : {}),
    },
  };
}

/* ---------- rule-based reading (shown without AI, and the fallback when AI output fails checks) ---------- */

export function readIndicator(x: IndResult): Reading {
  const f = x.facts;
  const reg = x.regime;
  const tf = tfLabel(x.candleH);
  if (x.kind === "rsi") {
    const v = f.rsi_now as number,
      hi = f.zone_upper as number,
      lo = f.zone_lower as number;
    const div = f.divergence as string;
    const zone = v >= hi ? "high" : v <= lo ? "low" : "mid";
    const headline =
      div !== "none"
        ? `${div === "bearish" ? "Bearish" : "Bullish"} divergence`
        : zone === "high"
          ? reg === "up"
            ? "Strong, not a sell"
            : "Stretched high"
          : zone === "low"
            ? reg === "down"
              ? "Weak, not a buy"
              : "Stretched low"
            : reg === "up"
              ? v <= 50
                ? "Pullback in an uptrend"
                : "Uptrend, room left"
              : reg === "down"
                ? v >= 50
                  ? "Bounce in a downtrend"
                  : "Downtrend, room left"
                : "Neutral in a range";
    const read =
      reg === "range"
        ? `Sideways market: RSI ${v} on ${tf} candles, so the classic ${lo}/${hi} zones apply. ${zone === "high" ? "Near the top of the range, a pullback is more likely than usual." : zone === "low" ? "Near the bottom of the range, a bounce is more likely than usual." : "Nothing extreme right now."}`
        : `${reg === "up" ? "Uptrend" : "Downtrend"}: RSI tends to stay between ${lo} and ${hi} here, so those are the levels to watch, not 70/30. RSI is ${v}.${div !== "none" ? ` Momentum is fading against price (${div} divergence).` : ""}`;
    const mistake =
      reg === "up"
        ? "Selling just because RSI is above 70. In an uptrend it can stay there for days; a dip toward 40–50 is the usual buy zone."
        : reg === "down"
          ? "Buying just because RSI is below 30. In a downtrend it can stay low; bounces toward 50–60 tend to fail."
          : "Trusting 70/30 once price breaks out of the range. Check the trend first.";
    const [dont, doIt] =
      reg === "up"
        ? ["Sell just because RSI is over 70", "Buy dips toward 40–50"]
        : reg === "down"
          ? ["Buy just because RSI is under 30", "Expect bounces to stall near 50–60"]
          : ["Trust 70/30 after a breakout", "Fade the extremes while the range holds"];
    return { headline, read, mistake, weight: reg === "range" ? "high" : "medium", dont, do: doIt };
  }
  if (x.kind === "ema") {
    const up = f.fast_above_slow as boolean;
    const n = f.crosses_last_60_candles as number;
    const choppy = n >= 3 || reg === "range";
    return {
      headline: choppy ? "Crosses are unreliable here" : up ? "Trend up: averages stacked" : "Trend down: averages stacked",
      read: choppy
        ? `The ${f.fast_period} and ${f.slow_period} EMAs crossed ${n} times in the last 60 candles: the market is going sideways, so crosses keep reversing.`
        : `The ${f.fast_period} EMA is ${up ? "above" : "below"} the ${f.slow_period}, and price is ${Math.abs(f.price_vs_fast_pct as number)}% ${(f.price_vs_fast_pct as number) >= 0 ? "above" : "below"} the fast one. Pullbacks to the fast average are where the trend usually resumes.`,
      mistake: choppy
        ? "Trading every cross in a sideways market. Each one costs fees and a small loss when it flips back."
        : "Entering on the cross itself. It confirms a move that has already happened; waiting for a pullback to the average gives a better price.",
      weight: choppy ? "low" : "high",
      dont: choppy ? "Trade every cross" : "Enter on the cross itself",
      do: choppy ? "Wait for a trend to form" : `Enter on pullbacks to the EMA ${f.fast_period}`,
    };
  }
  if (x.kind === "bb") {
    const pb = f.percent_b as number;
    const sq = f.squeeze as boolean;
    const walk =
      reg === "up" ? (f.closes_above_upper_last_10 as number) : reg === "down" ? (f.closes_below_lower_last_10 as number) : 0;
    return {
      headline: sq
        ? "Squeeze: a big move is building"
        : walk >= 2
          ? "Walking the band"
          : pb >= 100
            ? "Above the upper band"
            : pb <= 0
              ? "Below the lower band"
              : "Inside the bands",
      read: sq
        ? `Bands are narrower than ${100 - (f.bandwidth_rank_pct as number)}% of the last 100 candles. Quiet periods like this usually end with a sharp move, but the bands don't say which way.`
        : reg === "range"
          ? `Sideways market: price tends to swing between the bands. It sits at ${pb}% of the band width now (0 = lower band, 100 = upper).`
          : `${reg === "up" ? "Uptrend" : "Downtrend"}: in a trend price can ride the ${reg === "up" ? "upper" : "lower"} band for a long time. Price is at ${pb}% of the band width.`,
      mistake: sq
        ? "Guessing the direction of the breakout. Wait for a close outside a band first."
        : reg === "range"
          ? "Fading a touch of the band after the range has broken. Check that price is still going sideways."
          : `Treating a touch of the ${reg === "up" ? "upper" : "lower"} band as a reversal signal. In a trend it is a sign of strength.`,
      weight: sq ? "medium" : reg === "range" ? "high" : "medium",
      dont: sq
        ? "Guess the breakout direction"
        : reg === "range"
          ? "Fade a band once the range breaks"
          : "Read a band touch as a reversal",
      do: sq
        ? "Wait for a close outside a band"
        : reg === "range"
          ? "Fade band touches inside the range"
          : "Read a band walk as strength",
    };
  }
  const n = f.crosses_last_40_candles as number;
  const above = f.above_zero as boolean;
  const lc = f.last_cross as string;
  const div = f.divergence as string;
  const noisy = x.candleH < 1 || n >= 4 || reg === "range";
  return {
    headline:
      div !== "none"
        ? `${div === "bearish" ? "Bearish" : "Bullish"} divergence`
        : noisy
          ? "Too noisy to time with"
          : above
            ? "Momentum up"
            : "Momentum down",
    read: `MACD is ${above ? "above" : "below"} zero, so ${above ? "the short average leads up" : "the short average leads down"}. ${lc !== "none" ? `Last cross was ${lc}, ${f.candles_since_cross} candles ago.` : "No recent cross."} ${(f.histogram_growing as boolean) ? "Momentum is building." : "Momentum is fading."}`,
    mistake: noisy
      ? `Using each cross as an entry. It crossed ${n} times in the last 40 candles; most of those flipped back.`
      : "Taking a cross on the wrong side of zero (a bullish cross below zero) as a strong signal. Those go against the bigger trend.",
    weight: noisy ? "low" : "medium",
    dont: noisy ? "Take every cross as an entry" : "Trust crosses on the wrong side of zero",
    do: noisy ? "Use it only to confirm the trend" : "Favour crosses in the trend's direction",
  };
}

/* ---------- trade verdict ---------- */

/** Whether the indicator, read for this regime, agrees with a trade in direction `g` lasting `horizonH` hours. */
export function judgeTrade(x: IndResult, g: 1 | -1, horizonH: number): Verdict {
  const f = x.facts;
  const up = g > 0;
  const side = up ? "long" : "short";
  const candles = horizonH / x.candleH;
  let stance: Verdict["stance"] = "mixed",
    s = 2,
    line = "";
  if (x.kind === "rsi") {
    const v = f.rsi_now as number,
      hi = f.zone_upper as number,
      lo = f.zone_lower as number,
      div = f.divergence as string;
    if (x.regime === "range") {
      if (up ? v <= lo + 5 : v >= hi - 5)
        [stance, s, line] = [
          "agrees",
          4,
          `Buying low / selling high in a range: RSI ${v} is near the ${up ? "bottom" : "top"} of its range.`,
        ];
      else if (up ? v >= hi - 5 : v <= lo + 5)
        [stance, s, line] = [
          "disagrees",
          4,
          `In a range RSI ${v} is near the ${up ? "top" : "bottom"}: a ${side} here buys the expensive end.`,
        ];
      else line = `RSI ${v} is mid-range in a sideways market: no edge either way.`;
    } else {
      const withTrend = (x.regime === "up") === up;
      if (!withTrend)
        [stance, s, line] = [
          "disagrees",
          v >= hi || v <= lo ? 3 : 4,
          `This ${side} fights the ${x.regime === "up" ? "uptrend" : "downtrend"}. RSI ${v} being ${up ? "low" : "high"} is not a reason on its own in a trend.`,
        ];
      else if (up ? v <= 55 : v >= 45)
        [stance, s, line] = [
          "agrees",
          4,
          `A ${side} on a pullback with the trend: RSI ${v} has cooled off, which is the textbook spot.`,
        ];
      else
        [stance, s, line] = [
          "mixed",
          2,
          `With the trend, but RSI ${v} is already stretched; entries after a pullback tend to be better.`,
        ];
      if (div !== "none" && (div === "bearish") === up)
        [stance, s, line] = ["mixed", 3, `${line} Note the ${div} divergence: momentum is fading.`];
    }
  } else if (x.kind === "ema") {
    const fa = f.fast_above_slow as boolean;
    const choppy = (f.crosses_last_60_candles as number) >= 3 || x.regime === "range";
    if (choppy) line = `The averages keep crossing, so they don't confirm a ${side} or argue against it.`;
    else if (fa === up)
      [stance, s, line] = [
        "agrees",
        4,
        `The ${f.fast_period} EMA is ${up ? "above" : "below"} the ${f.slow_period}: your ${side} is with the trend.`,
      ];
    else
      [stance, s, line] = [
        "disagrees",
        4,
        `The ${f.fast_period} EMA is ${up ? "below" : "above"} the ${f.slow_period}: your ${side} goes against the trend.`,
      ];
  } else if (x.kind === "bb") {
    const pb = f.percent_b as number;
    if (f.squeeze) line = `Bands are squeezed: a breakout is likely but its direction isn't known yet.`;
    else if (x.regime === "range") {
      if (up ? pb <= 20 : pb >= 80)
        [stance, s, line] = [
          "agrees",
          3,
          `In a range, a ${side} from the ${up ? "lower" : "upper"} band (${pb}%) has room to the other side.`,
        ];
      else if (up ? pb >= 80 : pb <= 20)
        [stance, s, line] = [
          "disagrees",
          3,
          `In a range, a ${side} at ${pb}% of the band width starts near the ${up ? "top" : "bottom"}.`,
        ];
      else line = `Price is mid-band (${pb}%): no edge from the bands.`;
    } else if ((x.regime === "up") === up)
      [stance, s, line] = [
        "agrees",
        3,
        `With the trend; price riding the ${up ? "upper" : "lower"} band is strength, not a reversal.`,
      ];
    else
      [stance, s, line] = [
        "disagrees",
        3,
        `Against the trend: a touch of the ${up ? "lower" : "upper"} band in a ${x.regime === "up" ? "uptrend" : "downtrend"} is not a reversal signal.`,
      ];
  } else {
    const above = f.above_zero as boolean;
    const growing = f.histogram_growing as boolean;
    const noisy = x.candleH < 1 || (f.crosses_last_40_candles as number) >= 4 || x.regime === "range";
    if (above === up && growing)
      [stance, s, line] = ["agrees", noisy ? 2 : 3, `MACD momentum points ${up ? "up" : "down"} and is building.`];
    else if (above !== up && !growing)
      [stance, s, line] = ["mixed", 2, `MACD still points ${above ? "up" : "down"}, but momentum is fading.`];
    else if (above !== up)
      [stance, s, line] = ["disagrees", noisy ? 2 : 3, `MACD momentum points ${above ? "up" : "down"}, against your ${side}.`];
    else line = `MACD points ${up ? "up" : "down"} with your ${side}, but momentum is fading.`;
    if (noisy && stance !== "mixed") line += " It flips often here, so give it little weight.";
  }
  // A trade much shorter than a candle never sees the indicator change.
  if (candles < 2) {
    s = 1;
    line += ` Your trade lasts under 2 ${tfLabel(x.candleH)} candles, so this barely updates before it ends.`;
  }
  const lbl = `${IND_NAME[x.kind]} ${stance === "agrees" ? "agrees" : stance === "disagrees" ? "disagrees" : "is mixed"}`;
  return { stance, strength: Math.max(1, Math.min(5, s)) as Verdict["strength"], label: lbl, line };
}

/* ---------- the drawn line, read through the indicator ---------- */

/** One thing the indicator says about the drawn line, optionally pinned to a point on it. */
export interface LineCheck {
  tone: Tone;
  /** Short chart label (≤ 16 characters). */
  label: string;
  /** One sentence for the card. */
  text: string;
  /** Where on the drawn line (hours from now, price); absent for whole-line remarks. */
  at?: { t: number; p: number };
}

export interface Projection {
  pane: "price" | "sub";
  /** Projected series (t in hours from now), starting at the current candle so it joins the real series. */
  lines: { key: string; pts: { t: number; v: number }[] }[];
  /** Number of candle closes the drawn line covers on this view. */
  candles: number;
  checks: LineCheck[];
}

function priceAt(path: { t: number; p: number }[], h: number): number {
  if (h <= path[0]!.t) return path[0]!.p;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!,
      b = path[i]!;
    if (h <= b.t) return a.p + ((b.p - a.p) * (h - a.t)) / (b.t - a.t || 1);
  }
  return path[path.length - 1]!.p;
}

/** Extend the closes along the drawn line (one close per candle, plus the line's end), recompute the indicator
    and say what it means for the line: where it would get stretched, cross an average, leave the bands, etc.
    closes/times: the indicator's recent candles (times = candle starts, unix seconds; the last one in progress). */
export function projectIndicator(
  kind: IndKind,
  closes: number[],
  times: number[],
  candleH: number,
  path: { t: number; p: number }[],
  nowSec: number,
  dp = 2,
): Projection | null {
  if (closes.length < 60 || path.length < 2) return null;
  const sec = candleH * 3600;
  const tEnd = path[path.length - 1]!.t;
  const g = path[path.length - 1]!.p >= path[0]!.p ? 1 : -1;
  const up = g > 0;
  const { regime } = regimeOf(closes);
  const cl = [...closes],
    ts = [...times];
  const first = cl.length - 1;
  // Each candle that closes before the line ends, then the candle holding the line's end (closing at the target).
  const endStart = Math.floor((nowSec + tEnd * 3600) / sec) * sec;
  for (let start = ts[first]!; start <= endStart; start += sec) {
    const h = start === endStart ? tEnd : Math.min(tEnd, (start + sec - nowSec) / 3600);
    const p = priceAt(path, Math.max(0, h));
    if (start === ts[first]) cl[first] = p;
    else {
      cl.push(p);
      ts.push(start);
    }
  }
  const fut = Array.from({ length: cl.length - first }, (_x, k) => first + k);
  const hOf = (i: number) => (ts[i]! - nowSec) / 3600;
  // Where a candle's value sits on the drawn line: at its close, capped at the line's end.
  const atLine = (i: number) => {
    const t = Math.max(0, Math.min(tEnd, hOf(i) + candleH));
    return { t, p: priceAt(path, t) };
  };
  const series = (key: string, vs: number[]) => ({
    key,
    pts: [first - 1, ...fut].filter((i) => Number.isFinite(vs[i]!)).map((i) => ({ t: hOf(i), v: vs[i]! })),
  });
  const candles = fut.length;
  const end = cl.length - 1;
  const lineMin = fut.reduce((a, i) => (cl[i]! < cl[a]! ? i : a), fut[0]!);
  const lineMax = fut.reduce((a, i) => (cl[i]! > cl[a]! ? i : a), fut[0]!);
  const px = (v: number) => v.toFixed(dp);
  const checks: LineCheck[] = [];
  let pane: Projection["pane"] = "price";
  let lines: Projection["lines"] = [];

  if (kind === "rsi") {
    pane = "sub";
    const v = rsi(cl, 14);
    lines = [series("rsi", v)];
    const [lo, hi] = regime === "up" ? [40, 80] : regime === "down" ? [20, 60] : [30, 70];
    const peak = fut.reduce((a, i) => ((up ? v[i]! > v[a]! : v[i]! < v[a]!) ? i : a), fut[0]!);
    const pv = Math.round(v[peak]!);
    if (up ? pv >= hi : pv <= lo)
      checks.push({
        tone: "r",
        label: `RSI ${pv} here`,
        text: `Your line takes RSI to ${pv}, past the ${up ? hi : lo} edge of its normal range: moves often pause there before your target.`,
        at: atLine(peak),
      });
    else
      checks.push({
        tone: "g",
        label: `RSI ${pv}`,
        text: `RSI stays inside its ${lo}–${hi} range along your line (${pv} at most), so the move isn't overstretched.`,
        at: atLine(peak),
      });
    // A drawn dip (long) or bounce (short) that reaches the other edge is where trend pullbacks usually turn.
    const turn = up ? lineMin : lineMax;
    const tv = Math.round(v[turn]!);
    if (turn !== end && (up ? tv <= lo + 5 : tv >= hi - 5))
      checks.push({
        tone: (regime === "up") === up || regime === "range" ? "g" : "n",
        label: `RSI ${tv} at dip`,
        text: `Your ${up ? "dip" : "bounce"} takes RSI to ${tv}, near the ${up ? lo : hi} edge: ${regime === "range" ? "in a range that's a common turning point" : (regime === "up") === up ? "in this trend that's where pullbacks usually turn" : "against the trend that's often not the end of the move"}.`,
        at: atLine(turn),
      });
  } else if (kind === "ema") {
    const [nf, ns] = candleH >= 24 ? [50, 200] : [20, 50];
    const f = ema(cl, nf),
      s = ema(cl, ns);
    lines = [series("fast", f), series("slow", s)];
    // The line dipping through the slow average (long) or bouncing above it (short).
    const breach = fut.find((i) => (up ? cl[i]! < s[i]! : cl[i]! > s[i]!) && i !== end);
    if (breach !== undefined)
      checks.push({
        tone: (regime === "up") === up ? "r" : "n",
        label: `Through EMA ${ns}`,
        text: `Your ${up ? "dip goes below" : "bounce goes above"} the EMA ${ns} (${px(s[breach]!)}): ${(regime === "up") === up ? "in this trend that usually means the trend is breaking" : "it has to win that level back"}.`,
        at: atLine(breach),
      });
    const x = fut.find((i) => i > first && Math.sign(f[i]! - s[i]!) !== Math.sign(f[i - 1]! - s[i - 1]!));
    if (x !== undefined)
      checks.push({
        tone: f[x]! > s[x]! === up ? "g" : "r",
        label: f[x]! > s[x]! ? "Bull cross" : "Bear cross",
        text: `Your line would flip the averages ${f[x]! > s[x]! ? "up" : "down"} (EMA ${nf} ${f[x]! > s[x]! ? "above" : "below"} ${ns}), confirming ${(f[x]! > s[x]!) === up ? "your" : "the opposite"} direction.`,
        at: atLine(x),
      });
    const both = up ? cl[end]! > f[end]! && cl[end]! > s[end]! : cl[end]! < f[end]! && cl[end]! < s[end]!;
    checks.push({
      tone: both ? "g" : "r",
      label: both ? "Target clear" : "Target vs EMA",
      text: both
        ? `Your target ends ${up ? "above" : "below"} both averages: the trend would be on your side.`
        : `Even at your target, price would be ${up ? "below" : "above"} an average: the trend would still lean against you.`,
      at: atLine(end),
    });
  } else if (kind === "bb") {
    const { mid, upper, lower } = bollinger(cl, 20, 2);
    lines = [series("upper", upper), series("mid", mid), series("lower", lower)];
    const out = up ? cl[end]! > upper[end]! : cl[end]! < lower[end]!;
    checks.push({
      tone: out ? (regime === "range" ? "r" : "n") : "g",
      label: out ? "Beyond band" : "Inside bands",
      text: out
        ? `Your target is ${up ? "above" : "below"} where the ${up ? "upper" : "lower"} band would be (${px(up ? upper[end]! : lower[end]!)}): ${regime === "range" ? "in a range that rarely holds" : "it needs a breakout"}.`
        : `Your target stays inside the projected bands (${px(up ? upper[end]! : lower[end]!)}): a normal-sized move here.`,
      at: atLine(end),
    });
    const turn = up ? lineMin : lineMax;
    if (turn !== end && (up ? cl[turn]! <= lower[turn]! : cl[turn]! >= upper[turn]!))
      checks.push({
        tone: regime === "range" ? "g" : "n",
        label: up ? "Dip at band" : "Bounce at band",
        text: `Your ${up ? "dip touches the lower" : "bounce touches the upper"} band: ${regime === "range" ? "in a range that's a common turning point" : "in a trend that can also mean the move keeps going"}.`,
        at: atLine(turn),
      });
  } else {
    pane = "sub";
    const { line, signal, hist } = macd(cl);
    lines = [series("macd", line), series("signal", signal)];
    const start = hist[first - 1]!,
      fin_ = hist[end]!;
    const x = fut.find((i) => i > first - 1 && Math.sign(hist[i]!) !== Math.sign(hist[i - 1]!));
    if (x !== undefined)
      checks.push({
        tone: hist[x]! > 0 === up ? "g" : "r",
        label: hist[x]! > 0 ? "Bull cross" : "Bear cross",
        text: `Your line would turn MACD momentum ${hist[x]! > 0 ? "up" : "down"} along the way.`,
        at: atLine(x),
      });
    checks.push({
      tone: fin_ > 0 === up ? "g" : "r",
      label: fin_ > 0 === up ? "Momentum with you" : "Momentum against",
      text:
        fin_ > 0 === up
          ? `At your target, momentum would point ${up ? "up" : "down"} with your trade${(start > 0) !== (fin_ > 0) ? ", a turn your line needs to happen" : ""}.`
          : `Even at your target, MACD momentum would still point ${up ? "down" : "up"}: your line moves faster than momentum turns.`,
      at: atLine(end),
    });
  }
  if (candles < 2)
    checks.push({
      tone: "n",
      label: "Too short",
      text: `Your line covers under 2 ${tfLabel(candleH)} candles, so the indicator barely moves. A smaller candle size shows more.`,
    });
  return { pane, lines, candles, checks: checks.slice(0, 3) };
}

/** The setup verdict adjusted by what the indicator says about the drawn line. A problem on the line counts more
    than a supporting point, because one stretched or blocked spot can stop the move before the target. */
export function combineVerdict(kind: IndKind, v: Verdict, checks: LineCheck[]): Verdict {
  const base = v.stance === "agrees" ? v.strength : v.stance === "disagrees" ? -v.strength : 0;
  const good = checks.filter((c) => c.tone === "g");
  const bad = checks.filter((c) => c.tone === "r");
  if (!good.length && !bad.length) return v;
  const score = base + good.length - 3 * bad.length;
  const stance: Verdict["stance"] = score >= 2 ? "agrees" : score <= -2 ? "disagrees" : "mixed";
  const strength = Math.max(1, Math.min(5, Math.round(Math.abs(score)))) as Verdict["strength"];
  // Short trades barely move the indicator: keep the minimal weight the setup verdict gave them.
  const s = v.strength === 1 ? 1 : strength;
  const lineNote = bad[0]?.text ?? good[0]?.text;
  return {
    stance,
    strength: s,
    label: `${IND_NAME[kind]} ${stance === "agrees" ? "agrees" : stance === "disagrees" ? "disagrees" : "is mixed"}`,
    line: lineNote ? `${v.line} Along your line: ${lineNote.charAt(0).toLowerCase()}${lineNote.slice(1)}` : v.line,
  };
}
