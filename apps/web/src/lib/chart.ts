/* SVG price chart: history, the drawn trade line, trade levels, conflict band, fog and replay.
   Rendered as an SVG string for speed (it redraws on every pointer move while drawing). */
import { clock, getClockBase, hhmm, type IndPoint, type IndResult, type Projection, type Pt, px, relDur } from "@easyperp/core";

/** What the chart needs to draw an indicator (times are unix seconds). */
export type IndDraw = Pick<IndResult, "label" | "pane" | "lines" | "bars" | "fill" | "levels" | "range" | "marks" | "candleH"> & {
  /** The indicator run along the drawn line (dashed, right of Now) and its checks pinned to the line. */
  proj?: Projection | null;
};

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
  /** Hide the "Now hh:mm" tag (small charts in a list, where every tag would read the same). */
  noNowTag?: boolean;
  faint?: boolean;
  /** Exit and target lines can be dragged (trade chart). */
  dragLevels?: boolean;
  /** Price history as a line (default) or candlesticks. */
  style?: "line" | "candle";
  /** Candle size in hours (candlestick style). */
  candleH?: number;
  /** Indicator overlay (price pane) or sub-pane (RSI, MACD). */
  ind?: IndDraw | null;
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

function tag(x: number, y: number, txt: string, cls: string, anchor: "start" | "middle" | "end" = "start", grab?: string) {
  const w = txt.length * 7.2 + 14,
    h = 19;
  const rx = anchor === "end" ? x - w : anchor === "middle" ? x - w / 2 : x;
  return `<g class="tag ${cls}"${grab ? ` data-grab="${grab}"` : ""}><rect x="${f1(rx)}" y="${f1(y - h / 2)}" width="${f1(w)}" height="${h}"/><text x="${f1(rx + 7)}" y="${f1(y + 3.8)}">${txt}</text></g>`;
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
    pbAxis = small ? 20 : 28,
    pt = small ? 30 : 28;
  // Oscillators get their own pane under the price; the price pane ends above it.
  const ind = o.ind && !small ? o.ind : null;
  const subH = ind?.pane === "sub" ? Math.max(80, Math.round((H - pt - pbAxis) * 0.25)) : 0;
  const pb = pbAxis + subH;
  // Indicator points in chart hours (centred on the candle in candlestick style), past only.
  const nowS = Date.now() / 1000,
    indOff = candleOff(o, ind);
  const iT = (t: number) => Math.min(0, (t - nowS) / 3600 + indOff);
  const iIn = (q: IndPoint) => iT(q.t) >= tMin;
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
    if (ind?.pane === "price") for (const l of ind.lines) for (const q of l.pts) if (iIn(q)) vals.push(q.v);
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
    s += `<line x1="${xx}" x2="${xx}" y1="${pt}" y2="${H - pbAxis}"/>`;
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
  if (ind) s += drawInd(ind, { x, y, iT, iIn, off: indOff, tMin, nx, pl, x1, pt, yb, bot: H - pbAxis, dp });
  if (o.fog != null) {
    const fx = x(Math.max(0, o.fog));
    if (fx < x1 - 1) {
      s += `<rect class="c-fog" x="${fx}" y="${pt}" width="${x1 - fx}" height="${yb - pt}"/>`;
      if (!pred.length && o.fog <= 0)
        s += `<text class="c-foglbl" x="${(fx + x1) / 2}" y="${pt + 18}" text-anchor="middle">FUTURE HIDDEN</text>`;
    }
  }
  s += `<line class="c-now" x1="${nx}" x2="${nx}" y1="${pt - 4}" y2="${yb}"/>${o.noNowTag ? "" : tag(nx, pt - 14, `${o.nowLabel || "Now"} ${clock(0, o.base)}`, "now", "middle")}`;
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
    const ty = Math.min(yb - 40, y(P) + (yb - y(P)) * 0.55);
    // Fit the hint inside the shaded zone: ~0.56em per glyph for "Draw your trade", 7.3px per mono glyph below.
    const room = x1 - nx - 16;
    const fs = Math.max(12, Math.min(22, room / (15 * 0.56)));
    const short = room < 15 * 0.56 * fs;
    const t1 = short ? "Draw here" : "Draw your trade";
    const w = Math.max(t1.length * 0.56 * fs, room >= 110 ? 110 : 0);
    // Centred in the zone but never past its right edge, where the price axis labels sit.
    const tx = Math.max(nx + 8 + w / 2, Math.min((nx + x1) / 2, x1 - 8 - w / 2));
    s += `<text class="c-invite" style="font-size:${fs}px" x="${tx}" y="${ty}" text-anchor="middle">${t1}</text>`;
    if (room >= 110) s += `<text class="c-invite2" x="${tx}" y="${ty + 20}" text-anchor="middle">drag from Now →</text>`;
  }
  // [y, text, class, data-grab]: an exit or target tag doubles as a handle for dragging its line.
  const rtags: [number, string, string, string?][] = [];
  const grip = o.dragLevels && !small ? "↕ " : "";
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
      rtags.push([
        y(t.p),
        `${grip}${tgts.length > 1 ? `Target ${i + 1}` : "Target"} ${px(t.p, dp)}`,
        "target",
        grip ? `t${i}` : undefined,
      ]);
    }
    rtags.push(
      [y(c.entry), `Entry ${px(c.entry, dp)}`, "entry"],
      [y(c.stop), `${grip}Exit ${px(c.stop, dp)}`, "stop", grip ? "exit" : undefined],
    );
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
  for (const [ty, tx, cl, gr] of rtags) s += tag(Math.min(x1 + 4, W - (tx.length * 7.2 + 14) - 2), ty, tx, cl, "start", gr);
  if (ui.readout) {
    const rx = x(ui.readout.t),
      ry = y(ui.readout.p);
    const when = hhmm(baseMin + ui.readout.t * 60);
    s += `<line class="c-ro" x1="${rx}" x2="${rx}" y1="${pt}" y2="${yb}"/><line class="c-ro" x1="${pl}" x2="${x1}" y1="${ry}" y2="${ry}"/>${tag(x1 + 4, ry, px(ui.readout.p, dp), "ro")}${tag(rx, yb - 12, `${when} · ${relDur(ui.readout.t)}`, "ro", "middle")}`;
    // Label that follows the cursor: price, clock time and how far from now.
    const label = `$${px(ui.readout.p, dp)} · ${when} (${relDur(ui.readout.t)})`;
    const lw = label.length * 7.2 + 14;
    const lx = rx + 14 + lw > x1 ? rx - 14 - lw : rx + 14;
    const ly = ry - 22 < pt + 10 ? ry + 22 : ry - 22;
    s += tag(lx, ly, label, "ro cur");
  }
  if (ind?.proj) s += drawChecks(ind.proj, x, y, pt, H - pb, nx, x1);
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

/* ---------- indicators ---------- */

function candleOff(o: ChartOpts, ind: IndDraw | null) {
  return ind && o.style === "candle" ? (o.candleH ?? ind.candleH) / 2 : 0;
}

interface IndCtx {
  x: (t: number) => number;
  y: (p: number) => number;
  iT: (t: number) => number;
  iIn: (q: IndPoint) => boolean;
  /** Candle-centre offset (hours) for projected points. */
  off: number;
  tMin: number;
  nx: number;
  pl: number;
  x1: number;
  pt: number;
  /** Bottom of the price pane. */
  yb: number;
  /** Bottom of the sub-pane (above the time axis). */
  bot: number;
  dp: number;
}

/** Points in the window plus the one just before it, as [x, y]. */
function inWindow(ps: IndPoint[], k: IndCtx, yOf: (v: number) => number) {
  const first = ps.findIndex(k.iIn);
  if (first < 0) return [];
  return ps.slice(Math.max(0, first - 1)).map((q) => [k.x(Math.max(k.tMin, k.iT(q.t))), yOf(q.v)]);
}

function drawInd(ind: IndDraw, k: IndCtx): string {
  let s = '<g class="c-ind">';
  let ySub = (v: number) => v;
  if (ind.pane === "sub") {
    const top = k.yb + 16,
      bot = k.bot - 4;
    let lo: number, hi: number;
    if (ind.range) [lo, hi] = ind.range;
    else {
      const vs = [...ind.lines.flatMap((l) => l.pts), ...(ind.bars ?? [])].filter(k.iIn).map((q) => Math.abs(q.v));
      if (ind.proj) for (const l of ind.proj.lines) for (const q of l.pts) vs.push(Math.abs(q.v));
      hi = Math.max(1e-9, ...vs) * 1.15;
      lo = -hi;
    }
    ySub = (v: number) => top + ((hi - v) / (hi - lo)) * (bot - top);
    s += `<line class="i-sep" x1="${k.pl}" x2="${k.x1}" y1="${k.yb + 6}" y2="${k.yb + 6}"/>`;
    // Regime-adjusted zone (RSI): shaded between its two lines.
    const zone = (ind.levels ?? []).filter((l) => l.kind === "zone");
    if (zone.length === 2) {
      const a = ySub(Math.max(zone[0]!.v, zone[1]!.v)),
        b = ySub(Math.min(zone[0]!.v, zone[1]!.v));
      s += `<rect class="i-zone" x="${k.pl}" y="${f1(a)}" width="${f1(k.x1 - k.pl)}" height="${f1(b - a)}"/>`;
    }
    // Labels for the zone first; others only where they don't collide.
    const used: number[] = [];
    const lv = [...(ind.levels ?? [])].sort((a, b) => (a.kind === "zone" ? -1 : 0) - (b.kind === "zone" ? -1 : 0));
    for (const l of lv) {
      const yy = ySub(l.v);
      s += `<line class="i-lvl ${l.kind}" x1="${k.pl}" x2="${k.x1}" y1="${f1(yy)}" y2="${f1(yy)}"/>`;
      if (used.every((u) => Math.abs(u - yy) >= 11)) {
        used.push(yy);
        s += `<text class="i-ax ${l.kind}" x="${k.x1 + 8}" y="${f1(yy + 3.5)}">${l.label}</text>`;
      }
    }
    if (ind.bars?.length) {
      const inb = ind.bars.filter(k.iIn);
      const w = inb.length > 1 ? Math.max(1, ((k.nx - k.pl) / inb.length) * 0.6) : 3;
      const z = ySub(0);
      for (const q of inb) {
        const xx = k.x(k.iT(q.t)),
          yy = ySub(q.v);
        s += `<rect class="i-bar ${q.v >= 0 ? "up" : "dn"}" x="${f1(xx - w / 2)}" y="${f1(Math.min(z, yy))}" width="${f1(w)}" height="${f1(Math.max(0.5, Math.abs(yy - z)))}"/>`;
      }
    }
    const main = ind.lines[0];
    const lastV = main?.pts[main.pts.length - 1]?.v;
    if (lastV != null)
      s += `<text class="i-title" x="${k.pl + 4}" y="${k.yb + 19}">${ind.label} · ${Math.abs(lastV) >= 100 ? lastV.toFixed(0) : lastV.toFixed(Math.abs(lastV) < 1 ? 3 : 1)}</text>`;
  } else if (ind.fill) {
    const up = inWindow(ind.fill.upper, k, k.y),
      dn = inWindow(ind.fill.lower, k, k.y).reverse();
    if (up.length && dn.length) s += `<path class="i-fill" d="${lineD([...up, ...dn])}Z"/>`;
  }
  const yOf = ind.pane === "sub" ? ySub : k.y;
  const drawn: number[][][] = [];
  for (const l of ind.lines) {
    const P = inWindow(l.pts, k, yOf);
    if (P.length > 1) s += `<path class="i-ln ${l.key}" d="${lineD(P)}"/>`;
    drawn.push(P);
  }
  // Highest and lowest line point between two x positions (sub-pane labels keep clear of the lines).
  const span = (x0: number, x1: number) => {
    let a = Infinity,
      b = -Infinity;
    for (const P of drawn)
      for (const [px, py] of P)
        if (px! >= x0 && px! <= x1) {
          a = Math.min(a, py!);
          b = Math.max(b, py!);
        }
    return [a, b] as const;
  };
  // Projection along the drawn line: dashed, from the current candle into the future.
  if (ind.proj) {
    const yP = ind.proj.pane === "sub" ? ySub : k.y;
    for (const l of ind.proj.lines) {
      const P = l.pts.map((q) => [Math.min(k.x1, k.x(Math.max(k.tMin, q.t + k.off))), yP(q.v)]);
      if (P.length > 1) s += `<path class="i-ln i-proj ${l.key}" d="${lineD(P)}"/>`;
    }
  }
  if (ind.pane === "price") {
    // Legend in the top-left corner of the price pane.
    let lx = k.pl + 4;
    for (const l of ind.lines) {
      if (l.key === "upper" || l.key === "lower") continue;
      s += `<g class="i-leg ${l.key}"><line x1="${lx}" x2="${lx + 14}" y1="${k.pt + 10}" y2="${k.pt + 10}"/><text x="${lx + 18}" y="${k.pt + 13.5}">${l.label}</text></g>`;
      lx += l.label.length * 7.2 + 34;
    }
  }
  // Marks the reading refers to. Every mark gets a dot; labels go newest first and skip any that would overlap.
  const boxes: { x0: number; x1: number; y: number }[] = [];
  let dots = "",
    labels = "";
  for (const m of [...ind.marks].reverse()) {
    if (!k.iIn(m)) continue;
    const mx = k.x(k.iT(m.t)),
      my = (m.pane === "sub" ? ySub : k.y)(m.v);
    dots += `<circle class="${m.tone}" cx="${f1(mx)}" cy="${f1(my)}" r="4.5"/>`;
    const w = m.label.length * 7.2 + 14;
    const cx = Math.min(Math.max(mx, k.pl + w / 2), k.nx - w / 2);
    let ly: number;
    if (m.pane === "sub") {
      // Above or below every line under the label, inside the pane; no room either side: dot only.
      const [a, b] = span(cx - w / 2, cx + w / 2);
      const top = k.yb + 26,
        bot = k.bot - 12;
      if (Math.min(a, my) - 13 >= top) ly = Math.min(a, my) - 13;
      else if (Math.max(b, my) + 13 <= bot) ly = Math.max(b, my) + 13;
      else continue;
    } else ly = Math.max(k.pt + 8, m.tone === "g" ? my + 16 : my - 14);
    const box = { x0: cx - w / 2 - 4, x1: cx + w / 2 + 4, y: ly };
    if (boxes.some((b) => b.x0 < box.x1 && box.x0 < b.x1 && Math.abs(b.y - box.y) < 20)) continue;
    boxes.push(box);
    labels += tag(cx, ly, m.label, `imk ${m.tone}`, "middle");
  }
  s += `<g class="i-mark">${dots}</g>${labels}`;
  return `${s}</g>`;
}

/** What the indicator says about the drawn line, pinned to it (drawn on top of the line and its handle). */
function drawChecks(
  pr: Projection,
  x: (t: number) => number,
  y: (p: number) => number,
  pt: number,
  yb: number,
  nx: number,
  x1: number,
) {
  let s = "";
  const placed: number[][] = [];
  for (const c of pr.checks) {
    if (!c.at) continue;
    const cx = x(c.at.t),
      cy = y(c.at.p);
    const w = c.label.length * 7.2 + 14;
    let ly = cy + 26 > yb - 10 ? cy - 26 : cy + 26;
    const lx = Math.min(Math.max(cx, nx + w / 2 + 4), x1 - w / 2 - 4);
    if (placed.some(([px0, py]) => Math.abs(px0! - lx) < w && Math.abs(py! - ly) < 20)) ly += ly > cy ? 22 : -22;
    placed.push([lx, ly]);
    s += `<g class="i-check ${c.tone}"><line x1="${f1(cx)}" y1="${f1(cy)}" x2="${f1(lx)}" y2="${f1(ly)}"/><circle cx="${f1(cx)}" cy="${f1(cy)}" r="7"/></g>${tag(lx, Math.max(pt + 8, ly), c.label, `ichk ${c.tone}`, "middle")}`;
  }
  return s;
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
