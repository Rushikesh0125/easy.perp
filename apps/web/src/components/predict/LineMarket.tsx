/* The draw-the-line trade screen. A header says which market this is and where it is in its life (draw, plays,
   paid). The chart shows the last hour (or four) and, past the start line, the space you draw in. Once a market is
   playing you can switch to it: your line, everyone else's and the real price, with the leaderboard beside it. */
import { barSec, type Candle, type LineShape, lineScale, PREDICT, px, USD } from "@easyperp/core";
import { useRef, useState } from "react";
import { type LineView, predict, usePredict } from "../../lib/predict";
import { LineTutorial, tutorialSeen } from "./LineTutorial";
import { clock, JoinGate, left, StakePicker, usd } from "./shared";

const W = 1000;
const H = 400;
const PADL = 6;
const PADR = 66;
const TOP = 16;
const BOT = 28;
const MID = TOP + (H - TOP - BOT) / 2;

const pathD = (pts: { x: number; y: number }[]) =>
  pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
const viewRange = (len: number) => (len >= 240 ? 0.03 : 0.015);

function at(shape: LineShape, t: number) {
  if (t <= shape[0]!.t) return shape[0]!.r;
  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1]!,
      b = shape[i]!;
    if (t <= b.t) return a.r + ((b.r - a.r) * (t - a.t)) / (b.t - a.t || 1);
  }
  return shape[shape.length - 1]!.r;
}
/** The crowd's middle path: the median of every drawing, minute by minute. */
function middle(shapes: LineShape[], len: number): LineShape | null {
  if (shapes.length < 2) return null;
  const out: LineShape = [];
  for (let k = 0; k <= 24; k++) {
    const t = (len * k) / 24;
    const v = shapes.map((s) => at(s, t)).sort((a, b) => a - b);
    const m = v.length / 2;
    out.push({ t, r: v.length % 2 ? v[Math.floor(m)]! : (v[m - 1]! + v[m]!) / 2 });
  }
  return out;
}

function Grid({ y, range, x3 }: { y: (r: number) => number; range: number; x3: number }) {
  return (
    <g className="pd-grid">
      {[-1, -0.5, 0, 0.5, 1].map((k) => (
        <g key={k}>
          <line className={k === 0 ? "zero" : ""} x1={PADL} x2={x3} y1={y(1 + k * range)} y2={y(1 + k * range)} />
          <text x={W - 4} y={y(1 + k * range) + 4} textAnchor="end">
            {k === 0 ? "0%" : `${k > 0 ? "+" : "−"}${Math.abs(k * range * 100).toFixed(range < 0.02 ? 2 : 1)}%`}
          </text>
        </g>
      ))}
    </g>
  );
}

export type ChartStyle = "candles" | "line";

/** Candles drawn relative to `base` (the price that maps to 0%). */
function Candles({
  bars,
  base,
  cx,
  y,
  bw,
}: {
  bars: Candle[];
  base: number;
  cx: (c: Candle) => number;
  y: (r: number) => number;
  bw: number;
}) {
  return (
    <g className="pd-candles">
      {bars.map((c) => {
        const open = c[2] ?? c[1];
        const hi = c[3] ?? Math.max(c[1], open),
          lo = c[4] ?? Math.min(c[1], open);
        const x = cx(c);
        return (
          <g key={c[0]} className={c[1] >= open ? "up" : "dn"}>
            <line x1={x} x2={x} y1={y(hi / base)} y2={y(lo / base)} />
            <rect
              x={x - bw / 2}
              y={y(Math.max(c[1], open) / base)}
              width={bw}
              height={Math.max(1.5, Math.abs(y(open / base) - y(c[1] / base)))}
            />
          </g>
        );
      })}
    </g>
  );
}

/** Switch between candles and a plain line. */
export function StylePick({ value, onChange }: { value: ChartStyle; onChange: (s: ChartStyle) => void }) {
  return (
    <div className="seg pd-style" role="group" aria-label="Chart style">
      <button
        type="button"
        className={value === "candles" ? "on" : ""}
        aria-pressed={value === "candles"}
        aria-label="Candles"
        onClick={() => onChange("candles")}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M5 2v14M13 3v12" />
          <rect x="3" y="5" width="4" height="7" rx="1" />
          <rect x="11" y="7" width="4" height="5" rx="1" />
        </svg>
      </button>
      <button
        type="button"
        className={value === "line" ? "on" : ""}
        aria-pressed={value === "line"}
        aria-label="Line"
        onClick={() => onChange("line")}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M2 13l4-5 4 3 6-8" />
        </svg>
      </button>
    </div>
  );
}

/** The last hour (or four) and the space to draw the next one in. */
function DrawChart({
  m,
  len,
  candles,
  value,
  onChange,
  now,
  style,
}: {
  m: LineView;
  len: number;
  candles: Candle[];
  value: LineShape | null;
  onChange: (s: LineShape) => void;
  now: number;
  style: ChartStyle;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const drawing = useRef<LineShape | null>(null);
  const g = barSec(len);
  const hist = [...candles].sort((a, b) => a[0] - b[0]).filter((c) => c[0] * 1000 >= now - len * 60_000);
  const last = hist[hist.length - 1]?.[1];
  const histR = last ? hist.map((c) => ({ t: c[0] + g / 2, r: c[1] / last })) : [];
  const wicks = last && style === "candles" ? hist.flatMap((c) => [(c[3] ?? c[1]) / last, (c[4] ?? c[1]) / last]) : [];
  const { maxMove } = lineScale(len);
  const range = Math.min(
    maxMove,
    Math.max(
      viewRange(len),
      ...histR.map((p) => Math.abs(p.r - 1) * 1.1),
      ...wicks.map((r) => Math.abs(r - 1) * 1.1),
      ...(value ?? []).map((p) => Math.abs(p.r - 1) * 1.1),
    ),
  );
  const inner = W - PADR;
  const x1 = inner * 0.42,
    x2 = inner * 0.5,
    x3 = inner - 4;
  const nowS = now / 1000,
    t0 = nowS - len * 60;
  const xh = (t: number) => PADL + ((t - t0) / (nowS - t0)) * (x1 - PADL);
  const xd = (min: number) => x2 + (min / len) * (x3 - x2);
  const y = (r: number) => MID - ((r - 1) / range) * (MID - TOP);
  const rOf = (yy: number) => 1 + ((MID - yy) / (MID - TOP)) * range;

  const toPt = (e: React.PointerEvent) => {
    const b = ref.current!.getBoundingClientRect();
    const sx = ((e.clientX - b.left) / b.width) * W;
    const sy = ((e.clientY - b.top) / b.height) * H;
    const t = Math.min(len, Math.max(0, ((sx - x2) / (x3 - x2)) * len));
    return { t: Math.round(t * 100) / 100, r: Math.round(Math.min(1 + range, Math.max(1 - range, rOf(sy))) * 1e6) / 1e6 };
  };
  const end = value && value.length > 1 ? value[value.length - 1]!.r : 1;
  const onKey = (e: React.KeyboardEvent) => {
    const step = range / 25;
    let r: number;
    if (e.key === "ArrowUp" || e.key === "ArrowRight") r = end + step;
    else if (e.key === "ArrowDown" || e.key === "ArrowLeft") r = end - step;
    else if (e.key === "Home") r = 1;
    else return;
    e.preventDefault();
    r = Math.round(Math.min(1 + range, Math.max(1 - range, r)) * 1e5) / 1e5;
    onChange([
      { t: 0, r: 1 },
      { t: len, r },
    ]);
  };
  const pct = (r: number) => `${r >= 1 ? "+" : "−"}${Math.abs((r - 1) * 100).toFixed(2)}%`;
  const ticks = len >= 240 ? [0, 1, 2, 3, 4].map((h) => h * 60) : [0, 15, 30, 45, 60];

  return (
    <div
      className="pd-chartwrap pd-drawwrap"
      tabIndex={0}
      role="slider"
      aria-label={`Your line from ${clock(m.startAt)} to ${clock(m.endAt)}. Drag across the right side, or use the arrow keys to set where the price ends.`}
      aria-valuemin={-range * 100}
      aria-valuemax={range * 100}
      aria-valuenow={Math.round((end - 1) * 1000) / 10}
      aria-valuetext={value && value.length > 1 ? `Ends ${pct(end)}` : "Not drawn yet"}
      onKeyDown={onKey}
    >
      <svg
        ref={ref}
        className="pd-chart pd-draw"
        viewBox={`0 0 ${W} ${H}`}
        aria-hidden="true"
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture?.(e.pointerId);
          const q = toPt(e);
          drawing.current = [{ t: 0, r: 1 }, ...(q.t > len * 0.01 ? [q] : [])];
          onChange(drawing.current);
        }}
        onPointerMove={(e) => {
          const cur = drawing.current;
          if (!cur) return;
          const q = toPt(e);
          if (q.t > cur[cur.length - 1]!.t + len / 200) {
            drawing.current = [...cur, q];
            onChange(drawing.current);
          }
        }}
        onPointerUp={() => {
          const cur = drawing.current;
          drawing.current = null;
          const lastPt = cur?.[cur.length - 1];
          if (cur && lastPt && lastPt.t >= len * 0.875 && lastPt.t < len) onChange([...cur, { t: len, r: lastPt.r }]);
        }}
      >
        <rect className="pd-drawzone" x={x2} y={TOP} width={x3 - x2} height={H - TOP - BOT} rx={14} />
        <Grid y={y} range={range} x3={x3} />
        {style === "candles" && last ? (
          <Candles
            bars={hist}
            base={last}
            cx={(c) => xh(Math.min(c[0] + g / 2, nowS))}
            y={y}
            bw={Math.max(2, ((x1 - PADL) / Math.max(1, hist.length)) * 0.62)}
          />
        ) : (
          histR.length > 1 && <path className="pd-hist-line" d={pathD(histR.map((p) => ({ x: xh(p.t), y: y(p.r) })))} />
        )}
        <line className="pd-gap" x1={x1} x2={x2} y1={y(1)} y2={y(1)} />
        <line className="pd-now" x1={x1} x2={x1} y1={TOP} y2={H - BOT} />
        {value && value.length > 1 ? (
          <>
            <path className="pd-mine-line" d={pathD(value.map((p) => ({ x: xd(p.t), y: y(p.r) })))} />
            <circle className="pd-end" cx={xd(value[value.length - 1]!.t)} cy={y(end)} r={8} />
            <g className="pd-endtag">
              <rect x={x3 + 2} y={y(end) - 12} width={PADR - 6} height={24} rx={12} />
              <text x={x3 + 2 + (PADR - 6) / 2} y={y(end) + 4} textAnchor="middle">
                {pct(end)}
              </text>
            </g>
          </>
        ) : (
          <g className="pd-drawhint">
            <path d={`M${x2 + 30},${y(1) - 30} C ${x2 + 120},${y(1) - 80} ${x2 + 200},${y(1) + 40} ${x3 - 40},${y(1) - 50}`} />
            <text x={(x2 + x3) / 2} y={y(1) + 70} textAnchor="middle">
              Drag to draw
            </text>
          </g>
        )}
        <circle className="pd-startdot" cx={x2} cy={y(1)} r={7} />
        <g className="pd-times">
          <text x={PADL} y={H - 8}>
            {clock(t0 * 1000)}
          </text>
          {ticks.map((t) => (
            <text key={t} x={xd(t)} y={H - 8} textAnchor={t === 0 ? "start" : t === len ? "end" : "middle"}>
              {clock(m.startAt + t * 60_000)}
            </text>
          ))}
        </g>
      </svg>
    </div>
  );
}

/** A market that is playing out: the real price so far against your line and everyone else's. */
function LiveChart({
  m,
  len,
  candles,
  style,
  now,
}: {
  m: LineView;
  len: number;
  candles: Candle[];
  style: ChartStyle;
  now: number;
}) {
  const mine = m.mine?.shape ?? null;
  const g = barSec(len);
  const base = m.startPrice;
  const bars =
    style === "candles" && base
      ? [...candles].sort((a, b) => a[0] - b[0]).filter((c) => c[0] * 1000 >= m.startAt && c[0] * 1000 < Math.min(now, m.endAt))
      : [];
  const wicks = base ? bars.flatMap((c) => [(c[3] ?? c[1]) / base, (c[4] ?? c[1]) / base]) : [];
  const crowdMid = middle([...m.crowd, ...(mine ? [mine] : [])], len);
  const all = [...(m.actual ?? []), ...(mine ?? []), ...m.crowd.flat()];
  const range = Math.max(viewRange(len) / 2, ...all.map((q) => Math.abs(q.r - 1)), ...wicks.map((r) => Math.abs(r - 1))) * 1.12;
  const inner = W - PADR;
  const x3 = inner - 4;
  const x = (t: number) => PADL + (t / len) * (x3 - PADL);
  const y = (r: number) => MID - ((r - 1) / range) * (MID - TOP);
  const pts = (s: LineShape) => s.map((q) => ({ x: x(q.t), y: y(q.r) }));
  const ticks = len >= 240 ? [0, 60, 120, 180, 240] : [0, 15, 30, 45, 60];
  const lastReal = m.actual?.[m.actual.length - 1];
  return (
    <div className="pd-chartwrap">
      <svg
        className="pd-chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="The real price so far against your line and the other players' lines"
      >
        <Grid y={y} range={range} x3={x3} />
        {m.crowd.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: drawings have no id and don't reorder
          <path key={i} className="pd-crowd-line" d={pathD(pts(s))} />
        ))}
        {crowdMid && <path className="pd-mid-line" d={pathD(pts(crowdMid))} />}
        {mine && <path className="pd-mine-line" d={pathD(pts(mine))} />}
        {bars.length && base ? (
          <Candles
            bars={bars}
            base={base}
            cx={(c) => x(Math.min((c[0] + g / 2) * 1000 - m.startAt, now - m.startAt) / 60_000)}
            y={y}
            bw={Math.max(2, ((x3 - PADL) / ((len * 60) / g)) * 0.62)}
          />
        ) : (
          m.actual && m.actual.length > 1 && <path className="pd-real-line" d={pathD(pts(m.actual))} />
        )}
        {lastReal && <circle className="pd-realdot" cx={x(lastReal.t)} cy={y(lastReal.r)} r={6} />}
        <circle className="pd-startdot" cx={x(0)} cy={y(1)} r={6} />
        <g className="pd-times">
          {ticks.map((t) => (
            <text key={t} x={x(t)} y={H - 8} textAnchor={t === 0 ? "start" : t === len ? "end" : "middle"}>
              {clock(m.startAt + t * 60_000)}
            </text>
          ))}
        </g>
      </svg>
      <div className="pd-legend fs-s">
        <span>
          <i className="real" />
          Price
        </span>
        {mine && (
          <span>
            <i className="mine" />
            Yours
          </span>
        )}
        {crowdMid && (
          <span>
            <i className="mid" />
            Crowd middle
          </span>
        )}
        {m.crowd.length > 0 && (
          <span>
            <i className="crowd" />
            {m.crowd.length} others
          </span>
        )}
      </div>
    </div>
  );
}

/** Further than the middle drawing loses, closer wins: as a picture. */
function RulePic({ me }: { me: { acc: number; median: number } | null }) {
  // Your dot: left of the middle if you're below the median, right if above.
  const pos = me ? Math.min(340, Math.max(20, 180 + (me.acc - me.median) * 6)) : null;
  return (
    <svg
      className="pd-rulepic"
      viewBox="0 0 360 96"
      role="img"
      aria-label="Lines further from the price than the middle one lose; closer ones win."
    >
      <rect className="lose" x="0" y="30" width="186" height="34" rx="17" />
      <rect className="win" x="174" y="30" width="186" height="34" rx="17" />
      <line className="mid" x1="180" x2="180" y1="20" y2="74" />
      {[22, 52, 84, 112, 142, 214, 246, 276, 306, 336].map((cx, i) => (
        <circle key={cx} className={cx < 180 ? "dl" : "dw"} cx={cx} cy={i % 2 ? 41 : 53} r={5} />
      ))}
      {pos != null && <circle className="you" cx={pos} cy={47} r={9} />}
      <text x="90" y="90" textAnchor="middle" className="tl">
        Further: lose
      </text>
      <text x="270" y="90" textAnchor="middle" className="tw">
        Closer: win
      </text>
      <text x="180" y="13" textAnchor="middle" className="tm">
        middle
      </text>
    </svg>
  );
}

export function LineMarket({ len, sym }: { len: number; sym: string }) {
  const data = usePredict((s) => s.data)!;
  const now = usePredict((s) => s.tick) + usePredict((s) => s.skew);
  const price = usePredict((s) => s.prices[sym]);
  const o = data.line.open;
  const r = data.line.running;
  const busy = usePredict((s) => s.busy === o.id);
  const draft = usePredict((s) => s.drafts[o.id] ?? null);
  const [view, setView] = useState<"next" | "now">("next");
  const [style, setStyle] = useState<ChartStyle>("candles");
  const [help, setHelp] = useState(() => !tutorialSeen());
  const [stake, setStake] = useState(5);
  const shown = draft ?? o.mine?.shape ?? null;
  const closed = now >= o.lockAt;
  const candles = data.candles[String(barSec(len)) as "60" | "300"] ?? [];
  const st = r.standing;
  const phase = (a: number, b: number) => Math.min(1, Math.max(0, (now - a) / Math.max(1, b - a)));

  return (
    <div className="pd-layout">
      <section className="panel pd-main">
        <div className="pd-linehead">
          <div className="pd-lineid">
            <b className="pd-calltitle">
              {sym} next {len >= 60 ? `${len / 60} hour${len > 60 ? "s" : ""}` : `${len}m`}
            </b>
            <small className="mono muted">{price ? `$${px(price, 2)}` : ""}</small>
          </div>
          <div className="seg" role="group" aria-label="Market length">
            {PREDICT.lineLengths.map((l) => (
              <button
                type="button"
                key={l}
                className={l === len ? "on" : ""}
                aria-pressed={l === len}
                onClick={() => predict.focus({ lineLen: l })}
              >
                {l / 60}h
              </button>
            ))}
          </div>
          <button type="button" className="btn sm pd-help" onClick={() => setHelp(true)}>
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M9.5 9.5a2.5 2.5 0 015 0c0 1.7-2.5 2-2.5 3.5M12 17h.01" />
            </svg>
            How it works
          </button>
          <ol className="pd-life" aria-label="This market">
            <li style={{ flexGrow: 1 }}>
              <span className="bar">
                <i style={{ width: `${phase(o.openAt, o.lockAt) * 100}%` }} />
              </span>
              <span className="fs-s">
                <b>Draw</b> <span className="mono muted">{closed ? "closed" : left(o.lockAt - now)}</span>
              </span>
            </li>
            <li style={{ flexGrow: 2 }}>
              <span className="bar">
                <i style={{ width: `${phase(o.startAt, o.endAt) * 100}%` }} />
              </span>
              <span className="fs-s">
                <b>Plays</b>{" "}
                <span className="mono muted">
                  {clock(o.startAt)}–{clock(o.endAt)}
                </span>
              </span>
            </li>
            <li style={{ flexGrow: 0.6 }}>
              <span className="bar" />
              <span className="fs-s">
                <b>Paid</b> <span className="mono muted">{clock(o.endAt + PREDICT.settleDelayMs)}</span>
              </span>
            </li>
          </ol>
        </div>

        <div className="pd-toolbar">
          <div className="seg" role="group" aria-label="Which market">
            <button
              type="button"
              className={view === "next" ? "on" : ""}
              aria-pressed={view === "next"}
              onClick={() => setView("next")}
            >
              Draw next
            </button>
            <button
              type="button"
              className={view === "now" ? "on" : ""}
              aria-pressed={view === "now"}
              onClick={() => setView("now")}
            >
              Playing now{r.players ? ` · ${r.players}` : ""}
            </button>
          </div>
          <span className="sp" />
          {view === "next" && draft && (
            <button type="button" className="btn sm" onClick={() => predict.setDraft(o.id, null)}>
              Redraw
            </button>
          )}
          <StylePick value={style} onChange={setStyle} />
        </div>
        {view === "next" ? (
          <DrawChart
            m={o}
            len={len}
            candles={candles}
            value={shown}
            onChange={(s) => predict.setDraft(o.id, s)}
            now={now}
            style={style}
          />
        ) : r.players ? (
          <LiveChart m={r} len={len} candles={candles} style={style} now={now} />
        ) : (
          <div className="pd-chart-empty muted">
            Nobody drew the market playing now ({clock(r.startAt)}–{clock(r.endAt)}).
          </div>
        )}
      </section>

      <aside className="panel pd-ticket">
        <RulePic me={view === "now" && st?.myAccuracy != null ? { acc: st.myAccuracy, median: st.median } : null} />

        {view === "next" ? (
          <>
            <div className="pd-pot">
              <span className="muted">Pot</span>
              <b className="mono">{usd(o.pot)}</b>
              <span className="muted fs-s">
                {o.players}/{data.minLinePlayers}+ players
              </span>
            </div>
            {!o.mine && <StakePicker value={stake} onChange={setStake} />}
            <JoinGate>
              <button
                type="button"
                className="btn pri pd-cta"
                disabled={!draft || busy || closed}
                onClick={() => predict.draw(o.id, o.mine ? undefined : stake * USD)}
              >
                {closed
                  ? "Starting…"
                  : busy
                    ? "Saving…"
                    : !draft && !o.mine
                      ? "Draw your line first"
                      : o.mine
                        ? "Save new line"
                        : `Enter with $${stake}`}
              </button>
            </JoinGate>
            {o.mine && (
              <p className="pd-mine line">
                In with {usd(o.mine.amount)}. Redraw until {clock(o.lockAt)}.
              </p>
            )}
          </>
        ) : (
          <div className="pd-pot">
            <span className="muted">Pot</span>
            <b className="mono">{usd(r.pot)}</b>
            <span className="muted fs-s mono">{left(r.endAt - now)} left</span>
          </div>
        )}

        <div className="pd-board">
          <div className="pd-tape-h fs-s muted">
            <span>Playing now</span>
            <span className="mono">{left(r.endAt - now)}</span>
          </div>
          {r.top.length ? (
            <ol>
              {r.top.map((t) => {
                const cls = st ? (t.accuracy > st.median ? "win" : t.accuracy < st.median ? "lose" : "") : "";
                return (
                  <li key={`${t.rank}-${t.who}`} className={`${cls}${t.me ? " me" : ""}`}>
                    <b className="mono muted">{t.rank}</b>
                    <span className="pd-av">{t.who}</span>
                    <span className="pd-acc">
                      <i style={{ width: `${t.accuracy}%` }} />
                    </span>
                    <b className="mono">{t.accuracy.toFixed(0)}</b>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="muted fs-s m0">{r.players ? "Scores show after the first minute." : "Nobody's playing this one."}</p>
          )}
          {r.players > 0 && r.players < data.minLinePlayers && (
            <p className="muted fs-s m0">Needs {data.minLinePlayers} players or everyone gets their money back.</p>
          )}
        </div>
      </aside>
      {help && <LineTutorial onClose={() => setHelp(false)} />}
    </div>
  );
}
