/* SVG price chart: history, the drawn trade line, trade levels, conflict band, fog and replay.
   Rendered as an SVG string for speed (it redraws on every pointer move while drawing). */
import { clock, getClockBase, hhmm, type Pt, px, relDur } from "@easyperp/core";

export interface Levels {
  g: 1 | -1;
  stop: number;
  entry: number;
  target: number;
  liq: number;
  entryMode: "now" | "dip";
  dip?: Pt | null;
  conflict?: { a: number; b: number } | null;
  /** All targets (extra ones first, the drawn end last). */
  targets?: { p: number; share: number }[];
}

export interface ChartOpts {
  m: { price: number; dp: number };
  hist: Pt[];
  tMin: number;
  tMax?: number;
  path?: Pt[];
  c?: Levels | null;
  levels?: boolean;
  mode?: "draw" | "updown" | "pos";
  invite?: boolean;
  handle?: boolean;
  fog?: number | null;
  actual?: Pt[] | null;
  marks?: { t: number; p: number; kind: "x" | "o" }[] | null;
  small?: boolean;
  room?: number;
  base?: number;
  nowLabel?: string;
  faint?: boolean;
  /** Exit and target lines can be dragged (trade chart). */
  dragLevels?: boolean;
  /** Price history as a line (default) or candlesticks. */
  style?: "line" | "candle";
  /** Candle size in hours (candlestick style). */
  candleH?: number;
}

interface Bar {
  /** Start, in hours relative to now. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/** Group history into candles of `g` hours, aligned to the wall clock so they match the exchange's candles.
    Real history already has one point per candle (with open/high/low); simulated history is aggregated. */
export function toBars(hist: Pt[], g: number, nowMs = Date.now()): Bar[] {
  const gs = g * 3600,
    now = nowMs / 1000,
    bars: Bar[] = [];
  let prev: number | null = null;
  for (const q of hist) {
    const start = Math.floor((now + q.t * 3600 + 1) / gs) * gs; // +1s: t is rounded, keep exact starts in their own candle
    const t = (start - now) / 3600;
    const o = q.o ?? prev ?? q.p,
      h = Math.max(q.h ?? q.p, o, q.p),
      l = Math.min(q.l ?? q.p, o, q.p);
    const b = bars[bars.length - 1];
    if (b && Math.abs(b.t - t) < 1e-6) {
      b.h = Math.max(b.h, h);
      b.l = Math.min(b.l, l);
      b.c = q.p;
    } else bars.push({ t, o, h, l, c: q.p });
    prev = q.p;
  }
  return bars;
}

/** Live drawing state owned by the chart component. */
export interface ChartUI {
  lock: { lo: number; hi: number } | null;
  draft: Pt[] | null;
  readout: { t: number; p: number } | null;
}

export interface Geo {
  W: number;
  H: number;
  pl: number;
  pr: number;
  pt: number;
  pb: number;
  lo: number;
  hi: number;
  P: number;
  tMin: number;
  tMax: number;
  x: (t: number) => number;
  y: (p: number) => number;
  tOf: (X: number) => number;
  pOf: (Y: number) => number;
}

const f1 = (n: number) => n.toFixed(1);

function smoothD(P: number[][]) {
  if (P.length < 2) return "";
  let d = `M${f1(P[0]![0]!)},${f1(P[0]![1]!)}`;
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[i - 1] || P[i]!,
      p1 = P[i]!,
      p2 = P[i + 1]!,
      p3 = P[i + 2] || p2;
    d += `C${f1(p1[0]! + (p2[0]! - p0[0]!) / 6)},${f1(p1[1]! + (p2[1]! - p0[1]!) / 6)} ${f1(p2[0]! - (p3[0]! - p1[0]!) / 6)},${f1(p2[1]! - (p3[1]! - p1[1]!) / 6)} ${f1(p2[0]!)},${f1(p2[1]!)}`;
  }
  return d;
}
const lineD = (P: number[][]) => (P.length ? `M${P.map((p) => `${f1(p[0]!)},${f1(p[1]!)}`).join(" L")}` : "");

function tag(x: number, y: number, txt: string, cls: string, anchor: "start" | "middle" | "end" = "start") {
  const w = txt.length * 6.4 + 14,
    h = 19;
  const rx = anchor === "end" ? x - w : anchor === "middle" ? x - w / 2 : x;
  return `<g class="tag ${cls}"><rect x="${f1(rx)}" y="${f1(y - h / 2)}" width="${f1(w)}" height="${h}"/><text x="${f1(rx + 7)}" y="${f1(y + 3.8)}">${txt}</text></g>`;
}
function niceStep(span: number) {
  const raw = span / 5,
    p = 10 ** Math.floor(Math.log10(raw));
  for (const k of [1, 2, 2.5, 5, 10]) if (raw <= k * p) return k * p;
  return 10 * p;
}

/** Draws into svg. Returns geometry for pointer mapping and, when there is a conflict, where the callout goes. */
export function renderChart(
  svg: SVGSVGElement,
  o: ChartOpts,
  ui: ChartUI,
): { geo: Geo; callout: { left: number; top: number } | null } | null {
  const W = svg.clientWidth,
    H = svg.clientHeight;
  if (!W || !H) return null;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const small = !!o.small,
    tMin = o.tMin,
    tMax = o.tMax ?? 6,
    m = o.m,
    P = m.price,
    dp = m.dp;
  const pl = small ? 8 : 12,
    pr = small ? 110 : 104,
    pb = small ? 20 : 28,
    pt = small ? 30 : 28;
  const drafting = !!ui.lock;
  const candle = o.style === "candle";
  const bars = candle ? toBars(o.hist, o.candleH ?? 0.25).filter((b) => b.t + (o.candleH ?? 0.25) > tMin) : [];
  const pred = drafting && ui.draft ? ui.draft : o.path || [];
  const c = o.c ?? null;
  let lo: number, hi: number;
  if (ui.lock) {
    lo = ui.lock.lo;
    hi = ui.lock.hi;
  } else {
    const vals = (candle ? bars.flatMap((b) => [b.h, b.l]) : o.hist.filter((h) => h.t >= tMin).map((h) => h.p)).concat(
      pred.map((q) => q.p),
    );
    if (o.actual) for (const q of o.actual) vals.push(q.p);
    if (c && o.levels) vals.push(c.stop, c.entry, c.target);
    const room = o.room ?? 0.06,
      pad = P * 0.006;
    lo = Math.min(Math.min(...vals) - pad, P * (1 - room));
    hi = Math.max(Math.max(...vals) + pad, P * (1 + room * 1.25));
  }
  const x = (t: number) => pl + ((t - tMin) / (tMax - tMin)) * (W - pl - pr);
  const y = (p: number) => pt + ((hi - p) / (hi - lo)) * (H - pt - pb);
  const tOf = (X: number) => tMin + ((X - pl) / (W - pl - pr)) * (tMax - tMin);
  const pOf = (Y: number) => hi - ((Y - pt) / (H - pt - pb)) * (hi - lo);
  const geo: Geo = { W, H, pl, pr, pt, pb, lo, hi, P, tMin, tMax, x, y, tOf, pOf };
  const nx = x(0),
    x1 = W - pr,
    yb = H - pb;
  let s = `<defs><pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" class="hatch-bg"/><line x1="0" y1="0" x2="0" y2="7" class="hatch-ln"/></pattern></defs>`;
  const invite = o.invite && !pred.length;
  s += `<rect class="c-future${invite ? " invite" : ""}" x="${nx}" y="${pt}" width="${x1 - nx}" height="${yb - pt}" rx="2"/>`;
  const tagYs = c && o.levels ? [c.target, c.entry, c.stop, c.liq].filter((v) => v >= lo && v <= hi).map(y) : [];
  // The last-price tag sits on the axis too; drop the axis number it would cover.
  if (o.actual?.length) tagYs.push(y(o.actual[o.actual.length - 1]!.p));
  const step = niceStep(hi - lo),
    sdp = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
  s += '<g class="c-grid">';
  for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
    const yy = y(p);
    s += `<line x1="${pl}" x2="${x1}" y1="${yy}" y2="${yy}"/>`;
    if (!tagYs.some((ty) => Math.abs(ty - yy) < 14) && yy > pt + 6 && yy < yb - 4)
      s += `<text class="c-axis" x="${x1 + 8}" y="${yy + 3.5}">${px(p, sdp)}</text>`;
  }
  s += "</g>";
  // Time axis: ticks at round clock times (every 5m to 1d), same spacing in the past and the future.
  const baseMin = o.base ?? getClockBase();
  const spanMin = (tMax - tMin) * 60;
  const maxTicks = small ? 4 : Math.max(4, Math.min(8, Math.floor((x1 - pl) / 70)));
  const every = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080, 20160].find((iv) => spanMin / iv <= maxTicks) ?? 40320;
  s += '<g class="c-grid">';
  for (let a = Math.ceil((baseMin + tMin * 60) / every) * every; a <= baseMin + tMax * 60 + 1e-6; a += every) {
    const xx = x((a - baseMin) / 60);
    if (xx < pl + 2 || xx > x1 - 2) continue;
    s += `<line x1="${xx}" x2="${xx}" y1="${pt}" y2="${yb}"/>`;
    // Midnight ticks show the date on the live chart (practice charts pass their own clock base).
    const midnight = ((Math.round(a) % 1440) + 1440) % 1440 === 0;
    const lbl =
      midnight && o.base == null
        ? new Date(Date.now() + (a - baseMin) * 60_000).toLocaleDateString("en-US", { month: "short", day: "numeric" })
        : hhmm(a);
    if (Math.abs(xx - nx) > 28 && xx > pl + 18)
      s += `<text class="c-axis" x="${xx}" y="${H - 8}" text-anchor="middle">${lbl}</text>`;
  }
  s += "</g>";
  // History inside the window, plus the one point just before it (clamped) so the line starts at the edge.
  const firstIn = o.hist.findIndex((h) => h.t >= tMin);
  const hp = (firstIn < 0 ? [] : o.hist.slice(Math.max(0, firstIn - 1))).map((h) => [x(Math.max(tMin, h.t)), y(h.p)]);
  if (candle) {
    const gw = x(o.candleH ?? 0.25) - x(0),
      bw = Math.max(1, Math.min(gw * 0.7, 14));
    s += '<g class="c-candles">';
    for (const b of bars) {
      const cx = clamp(x(b.t) + gw / 2, pl + bw / 2, nx - bw / 2),
        yo = y(b.o),
        yc = y(b.c),
        top = Math.min(yo, yc);
      s += `<g class="${b.c >= b.o ? "up" : "dn"}"><line x1="${f1(cx)}" x2="${f1(cx)}" y1="${f1(y(b.h))}" y2="${f1(y(b.l))}"/><rect x="${f1(cx - bw / 2)}" y="${f1(top)}" width="${f1(bw)}" height="${f1(Math.max(1, Math.abs(yc - yo)))}"/></g>`;
    }
    s += "</g>";
  } else if (hp.length)
    s += `<path class="c-histfill" d="${smoothD(hp)} L${nx},${yb} L${hp[0]![0]},${yb}Z"/><path class="c-hist" d="${smoothD(hp)}"/>`;
  if (o.fog != null) {
    const fx = x(Math.max(0, o.fog));
    if (fx < x1 - 1) {
      s += `<rect class="c-fog" x="${fx}" y="${pt}" width="${x1 - fx}" height="${yb - pt}"/>`;
      if (!pred.length && o.fog <= 0)
        s += `<text class="c-foglbl" x="${(fx + x1) / 2}" y="${pt + 18}" text-anchor="middle">FUTURE HIDDEN</text>`;
    }
  }
  s += `<line class="c-now" x1="${nx}" x2="${nx}" y1="${pt - 4}" y2="${yb}"/>${tag(nx, pt - 14, `${o.nowLabel || "Now"} ${clock(0, o.base)}`, "now", "middle")}`;
  if (invite) {
    const sx = nx,
      sy = y(P),
      ex = x1 - 28,
      // Ends near the top of the chart whatever its price range (a fixed +4.5% left a 15m chart).
      ey = Math.max(pt + 14, y(P + (hi - P) * 0.75)),
      cx1 = sx + (ex - sx) * 0.25,
      cx2 = sx + (ex - sx) * 0.55;
    s += `<path class="c-ghost" d="M${sx},${sy} C${cx1},${sy + 60} ${cx2},${sy + 40} ${(sx + ex) / 2},${(sy + ey) / 2 + 10} S${ex - 30},${ey + 6} ${ex},${ey}"/>`;
    s += `<circle class="c-start" cx="${sx}" cy="${sy}" r="9"/><circle class="c-ghostpen" cx="${sx}" cy="${sy}" r="7"/>`;
    const tx = (nx + x1) / 2,
      ty = Math.min(yb - 40, y(P) + (yb - y(P)) * 0.55);
    // Fit the hint inside the shaded zone: ~0.56em per glyph for "Draw your trade".
    const fs = Math.max(12, Math.min(22, (x1 - nx - 16) / (15 * 0.56)));
    s += `<text class="c-invite" style="font-size:${fs}px" x="${tx}" y="${ty}" text-anchor="middle">Draw your trade</text><text class="c-invite2" x="${tx}" y="${ty + 20}" text-anchor="middle">drag from Now →</text>`;
  }
  const rtags: [number, string, string][] = [];
  const conflictOn = !!(c && c.conflict && o.mode === "draw" && !drafting);
  if (c && o.levels) {
    const ex = c.entryMode === "dip" && c.dip ? x(c.dip.t) : nx;
    const tgts = c.targets?.length ? c.targets : [{ p: c.target, share: 1 }];
    s += `<line class="c-entry" x1="${ex}" x2="${x1}" y1="${y(c.entry)}" y2="${y(c.entry)}"/><line class="c-stop" x1="${nx}" x2="${x1}" y1="${y(c.stop)}" y2="${y(c.stop)}"/>`;
    // Wide invisible strips make the exit and target lines easy to grab (see Chart.tsx).
    if (o.dragLevels && !small) {
      s += `<line class="c-grab" data-grab="exit" x1="${nx}" x2="${x1}" y1="${y(c.stop)}" y2="${y(c.stop)}"/>`;
      for (const [i, t] of tgts.entries())
        s += `<line class="c-grab" data-grab="t${i}" x1="${nx}" x2="${x1}" y1="${y(t.p)}" y2="${y(t.p)}"/>`;
    }
    for (const [i, t] of tgts.entries()) {
      s += `<line class="c-target" x1="${nx}" x2="${x1}" y1="${y(t.p)}" y2="${y(t.p)}"/>`;
      rtags.push([y(t.p), `${tgts.length > 1 ? `Target ${i + 1}` : "Target"} ${px(t.p, dp)}`, "target"]);
    }
    rtags.push([y(c.entry), `Entry ${px(c.entry, dp)}`, "entry"], [y(c.stop), `Exit ${px(c.stop, dp)}`, "stop"]);
    if (conflictOn && c.dip) {
      const xa = x(Math.max(0, c.conflict!.a - 0.12)),
        xb = x(c.conflict!.b + 0.12),
        ya = y(c.stop),
        yd = y(c.dip.p);
      s += `<rect class="c-band" x="${xa}" y="${Math.min(ya, yd) - 3}" width="${xb - xa}" height="${Math.abs(yd - ya) + 6}" rx="3"/>`;
    }
  }
  if (pred.length > 1) {
    const PP = pred.map((q) => [x(q.t), y(q.p)]);
    s += drafting
      ? `<path class="c-pred" d="${lineD(PP)}"/>`
      : `<path class="c-pred ${o.mode === "updown" ? "implied" : ""} ${o.faint ? "faint" : ""}" d="${smoothD(PP)}"/>`;
  }
  if (o.actual && o.actual.length > 1) {
    const AP = o.actual.map((q) => [x(q.t), y(q.p)]);
    s += `<path class="c-actual" d="${lineD(AP)}"/>`;
    const L = AP[AP.length - 1]!;
    s += `<circle class="c-dot" cx="${L[0]}" cy="${L[1]}" r="5"/>`;
    rtags.push([L[1]!, px(o.actual[o.actual.length - 1]!.p, dp), "act"]);
  }
  for (const mm of o.marks || [])
    s += `<g class="c-cross"><circle cx="${x(mm.t)}" cy="${y(mm.p)}" r="7"/>${mm.kind === "x" ? `<path d="M${x(mm.t) - 3},${y(mm.p) - 3} L${x(mm.t) + 3},${y(mm.p) + 3} M${x(mm.t) + 3},${y(mm.p) - 3} L${x(mm.t) - 3},${y(mm.p) + 3}"/>` : ""}</g>`;
  // On narrow charts the dip label collides with the right-hand tags; the dot alone is enough there.
  if (c && o.mode === "draw" && c.dip && !drafting && !small && !o.actual && W >= 420)
    s += `<circle class="c-dip" cx="${x(c.dip.t)}" cy="${y(c.dip.p)}" r="4.5"/><text class="c-diplbl" x="${x(c.dip.t) + 12}" y="${y(c.dip.p) + 16}">your ${c.g > 0 ? "dip" : "bounce"} ${px(c.dip.p, dp)}</text>`;
  if (c && o.levels && conflictOn) {
    const cx = x(c.conflict!.a),
      cy = y(c.stop);
    s += `<g class="c-cross"><circle cx="${cx}" cy="${cy}" r="8"/><path d="M${cx - 3.5},${cy - 3.5} L${cx + 3.5},${cy + 3.5} M${cx + 3.5},${cy - 3.5} L${cx - 3.5},${cy + 3.5}"/></g>`;
  }
  if (o.handle && pred.length > 1 && !drafting) {
    const e = pred[pred.length - 1]!,
      hx = x(e.t),
      hy = y(e.p);
    s += `<circle class="c-hring" cx="${hx}" cy="${hy}" r="${small ? 7 : 11}"/><circle class="c-hdot" cx="${hx}" cy="${hy}" r="${small ? 2.5 : 4}"/>`;
    if (!small)
      s += tag(
        Math.min(hx, x1 - 70),
        hy - 26 < pt + 12 ? hy + 28 : hy - 26,
        `$${px(e.p, dp)} · ${clock(e.t, o.base)}`,
        "hd",
        "middle",
      );
  }
  if (c && o.levels) {
    const off = c.g > 0 ? c.liq < lo : c.liq > hi;
    if (!off) {
      s += `<line class="c-stop" x1="${nx}" x2="${x1}" y1="${y(c.liq)}" y2="${y(c.liq)}" style="stroke-dasharray:2 3"/>`;
      rtags.push([y(c.liq), `Forced ${px(c.liq, dp)}`, "liq"]);
    } else if (!small) rtags.push([c.g > 0 ? yb - 9 : pt + 9, `${c.g > 0 ? "↓ " : "↑ "}Forced ${px(c.liq, dp)}`, "liq"]);
  }
  // Right-hand tags never overlap: push apart downwards, then back up if the stack runs off the bottom.
  const gap = 21;
  rtags.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < rtags.length; i++) if (rtags[i]![0] - rtags[i - 1]![0] < gap) rtags[i]![0] = rtags[i - 1]![0] + gap;
  const last = rtags[rtags.length - 1];
  if (last && last[0] > yb - 9) {
    last[0] = yb - 9;
    for (let i = rtags.length - 2; i >= 0; i--) if (rtags[i + 1]![0] - rtags[i]![0] < gap) rtags[i]![0] = rtags[i + 1]![0] - gap;
  }
  // Long tags (e.g. an off-chart forced close) slide left rather than run past the edge.
  for (const [ty, tx, cl] of rtags) s += tag(Math.min(x1 + 4, W - (tx.length * 6.4 + 14) - 2), ty, tx, cl);
  if (ui.readout) {
    const rx = x(ui.readout.t),
      ry = y(ui.readout.p);
    const when = hhmm(baseMin + ui.readout.t * 60);
    s += `<line class="c-ro" x1="${rx}" x2="${rx}" y1="${pt}" y2="${yb}"/><line class="c-ro" x1="${pl}" x2="${x1}" y1="${ry}" y2="${ry}"/>${tag(x1 + 4, ry, px(ui.readout.p, dp), "ro")}${tag(rx, yb - 12, `${when} · ${relDur(ui.readout.t)}`, "ro", "middle")}`;
    // Label that follows the cursor: price, clock time and how far from now.
    const label = `$${px(ui.readout.p, dp)} · ${when} (${relDur(ui.readout.t)})`;
    const lw = label.length * 6.4 + 14;
    const lx = rx + 14 + lw > x1 ? rx - 14 - lw : rx + 14;
    const ly = ry - 22 < pt + 10 ? ry + 22 : ry - 22;
    s += tag(lx, ly, label, "ro cur");
  }
  let callout: { left: number; top: number } | null = null;
  if (c && conflictOn && !small) {
    const cx = x(c.conflict!.a),
      cy = y(c.stop);
    const L = Math.max(pl + 8, cx - 280),
      T = Math.max(pt + 6, cy - 200);
    callout = { left: L, top: T };
    s += `<path class="c-leader" d="M${L + 230},${T + 40} L${cx - 6},${T + 40} L${cx - 6},${cy - 10}"/>`;
  }
  svg.innerHTML = s;
  return { geo, callout };
}

/* ---------- drawing helpers ---------- */
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export { clamp };

/** Resample a raw freehand stroke to an even, smoothed path that starts at the current price. */
export function resample(pts: Pt[], P: number): Pt[] {
  const end = pts[pts.length - 1]!.t,
    step = Math.max(end / 32, 1 / 240), // ~16 points whatever the time range
    o: Pt[] = [];
  let j = 0;
  for (let t = 0; t <= end + 1e-9; t += step) {
    while (j < pts.length - 2 && pts[j + 1]!.t < t) j++;
    const a = pts[j]!,
      b = pts[j + 1] || a,
      u = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
    o.push({ t, p: a.p + (b.p - a.p) * u });
  }
  if (o[o.length - 1]!.t < end - 1e-6) o.push({ t: end, p: pts[pts.length - 1]!.p });
  let sm = o;
  for (let k = 0; k < 2; k++)
    sm = sm.map((q, i) => (i === 0 || i === sm.length - 1 ? q : { t: q.t, p: (sm[i - 1]!.p + 2 * q.p + sm[i + 1]!.p) / 4 }));
  sm[0] = { t: 0, p: P };
  return sm.filter((_q, i) => i % 2 === 0 || i === sm.length - 1).map((q) => ({ t: +q.t.toFixed(4), p: q.p }));
}

/** Move the end of a path (time and price), bending the rest of the path smoothly. */
export function setEnd(path: Pt[], nt: number, np: number, P: number): Pt[] {
  const e = path[path.length - 1]!,
    t0 = e.t,
    p0 = e.p;
  const out = path.map((q) => {
    const u = q.t / t0;
    return { t: +((q.t * nt) / t0).toFixed(4), p: q.p + (np - p0) * u * u };
  });
  out[0] = { t: 0, p: P };
  return out;
}
