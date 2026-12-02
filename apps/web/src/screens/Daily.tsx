/* Daily Chart: draw SOL's 12:00 → 16:00 UTC move before it locks; see the live path and the results. */
import { DAILY, type DailyShape, px } from "@easyperp/core";
import { useEffect, useRef } from "react";
import { AUTH_MODE } from "../auth/store";
import { Icon, Ti } from "../components/Icons";
import { crowdWritable, pct } from "../lib/crowd";
import { daily, loadDaily, useDaily } from "../lib/daily";
import { account, useApp } from "../store";

const W = 600,
  H = 260,
  PAD = 28;

const dayFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const localTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function until(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

/** Shared scale for drawing and showing: t 0..hours across, r around 1 up and down by `range`. */
function scale(range: number) {
  return {
    x: (t: number) => PAD + (t / DAILY.hours) * (W - PAD * 2),
    y: (r: number) => H / 2 - ((r - 1) / range) * (H / 2 - PAD),
    t: (x: number) => ((x - PAD) / (W - PAD * 2)) * DAILY.hours,
    r: (y: number) => 1 + ((H / 2 - y) / (H / 2 - PAD)) * range,
  };
}
const d = (pts: DailyShape, s: ReturnType<typeof scale>) =>
  pts.map((q, i) => `${i ? "L" : "M"}${s.x(q.t).toFixed(1)},${s.y(q.r).toFixed(1)}`).join(" ");

function Axes({ range, lockAt }: { range: number; lockAt: number }) {
  const s = scale(range);
  return (
    <g className="dy-axes">
      {[-1, -0.5, 0.5, 1].map((k) => (
        <g key={k}>
          <line x1={PAD} x2={W - PAD} y1={s.y(1 + k * range)} y2={s.y(1 + k * range)} />
          <text x={W - PAD - 2} y={s.y(1 + k * range) - 4} textAnchor="end">
            {pct(k * range, 1)}
          </text>
        </g>
      ))}
      <line className="zero" x1={PAD} x2={W - PAD} y1={s.y(1)} y2={s.y(1)} />
      {[0, 1, 2, 3, 4].map((h) => (
        <text key={h} x={s.x(h)} y={H - 6} textAnchor="middle">
          {localTime(lockAt + h * 3_600_000)}
        </text>
      ))}
    </g>
  );
}

/** Drag from the left (12:00, the lock price) to the right (16:00). */
function DailyPad({ value, onChange, lockAt }: { value: DailyShape | null; onChange: (s: DailyShape) => void; lockAt: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const range = 0.03;
  const s = scale(range);
  const drawing = useRef<DailyShape | null>(null);
  const toPt = (e: React.PointerEvent) => {
    const b = ref.current!.getBoundingClientRect();
    const x = ((e.clientX - b.left) / b.width) * W;
    const y = ((e.clientY - b.top) / b.height) * H;
    return {
      t: Math.min(DAILY.hours, Math.max(0, s.t(x))),
      r: Math.min(1 + range * 1.1, Math.max(1 - range * 1.1, s.r(y))),
    };
  };
  // Keyboard: arrows set where the price ends at the close, drawn as a straight line from the lock price.
  const end = value && value.length > 1 ? value[value.length - 1]!.r : 1;
  const step = 0.001;
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    let r: number;
    if (k === "ArrowUp" || k === "ArrowRight") r = end + step;
    else if (k === "ArrowDown" || k === "ArrowLeft") r = end - step;
    else if (k === "PageUp") r = end + step * 5;
    else if (k === "PageDown") r = end - step * 5;
    else if (k === "Home") r = 1;
    else return;
    e.preventDefault();
    r = Math.round(Math.min(1 + range, Math.max(1 - range, r)) * 10_000) / 10_000;
    onChange([
      { t: 0, r: 1 },
      { t: DAILY.hours, r },
    ]);
  };
  const endPct = `${end >= 1 ? "up" : "down"} ${Math.abs((end - 1) * 100).toFixed(1)}%`;
  return (
    <div
      className="dy-padwrap"
      tabIndex={0}
      role="slider"
      aria-label={`Your drawing. Drag from ${localTime(lockAt)} on the left to ${localTime(lockAt + DAILY.hours * 3_600_000)} on the right, or use the arrow keys to set where the price ends.`}
      aria-valuemin={-range * 100}
      aria-valuemax={range * 100}
      aria-valuenow={Math.round((end - 1) * 1000) / 10}
      aria-valuetext={value && value.length > 1 ? `Ends ${endPct}` : "Not drawn yet"}
      onKeyDown={onKey}
    >
      <svg
        ref={ref}
        className="dy-pad"
        viewBox={`0 0 ${W} ${H}`}
        aria-hidden="true"
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture?.(e.pointerId);
          const q = toPt(e);
          drawing.current = [{ t: 0, r: 1 }, ...(q.t > 0.05 ? [q] : [])];
          onChange(drawing.current);
        }}
        onPointerMove={(e) => {
          const cur = drawing.current;
          if (!cur) return;
          const q = toPt(e);
          if (q.t > cur[cur.length - 1]!.t + 0.02) {
            drawing.current = [...cur, q];
            onChange(drawing.current);
          }
        }}
        onPointerUp={() => {
          const cur = drawing.current;
          drawing.current = null;
          // Close enough to the end: finish it at 16:00.
          if (cur && cur.length > 1 && cur[cur.length - 1]!.t >= DAILY.hours - 0.5 && cur[cur.length - 1]!.t < DAILY.hours)
            onChange([...cur, { t: DAILY.hours, r: cur[cur.length - 1]!.r }]);
        }}
      >
        <Axes range={range} lockAt={lockAt} />
        {value && value.length > 1 ? (
          <path className="dy-mine" d={d(value, s)} />
        ) : (
          <text className="dy-hint" x={W / 2} y={H / 2 - 12} textAnchor="middle">
            Drag from {localTime(lockAt)} to {localTime(lockAt + DAILY.hours * 3_600_000)}
          </text>
        )}
        <circle className="dy-start" cx={s.x(0)} cy={s.y(1)} r={6} />
      </svg>
    </div>
  );
}

/** Your drawing (dashed) against the real path (solid). */
function Compare({ mine, actual, lockAt }: { mine: DailyShape | null; actual: DailyShape | null; lockAt: number }) {
  const all = [...(mine ?? []), ...(actual ?? [])];
  const range = Math.max(0.01, ...all.map((q) => Math.abs(q.r - 1))) * 1.15;
  const s = scale(range);
  return (
    <svg className="dy-pad" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Your drawing, dashed, against the real price">
      <Axes range={range} lockAt={lockAt} />
      {mine && <path className="dy-mine dashed" d={d(mine, s)} />}
      {actual && actual.length > 1 && <path className="dy-real" d={d(actual, s)} />}
    </svg>
  );
}

export function Daily() {
  const { data, offline, draft, saving } = useDaily();
  const user = useApp((s) => s.user);
  useEffect(() => {
    loadDaily();
    const t = setInterval(loadDaily, 60_000);
    return () => clearInterval(t);
  }, []);
  if (offline)
    return (
      <div className="blank">
        <b>The Daily Chart needs the server</b>
        <span className="muted">It can't be reached right now. Ideas and the demo board still work.</span>
      </div>
    );
  if (!data) return <p className="muted">Loading the Daily Chart…</p>;
  const { open, latest } = data;
  const now = Date.now();
  const canEnter = crowdWritable();
  const shown = draft ?? open.mine;
  const L = latest;
  const realEnd = L.actual?.[L.actual.length - 1];
  return (
    <>
      <section className="panel dy-card">
        <div className="dy-h">
          <span className="pill">{data.sym} · 4h</span>
          <b>{open.day === new Date(now).toISOString().slice(0, 10) ? "Today's" : "Tomorrow's"} Daily Chart</b>
          <span className="sp" />
          <span className="state live">
            <i />
            Locks in {until(open.lockAt - now)}
          </span>
        </div>
        <p className="muted dy-p">
          Draw how {data.sym} moves from {localTime(open.lockAt)} to {localTime(open.endAt)} (your time), relative to its price at{" "}
          {localTime(open.lockAt)}. Free to play. The closest drawing wins. {open.players} in so far.
        </p>
        <DailyPad value={shown} onChange={daily.setDraft} lockAt={open.lockAt} />
        <div className="row" style={{ justifyContent: "space-between" }}>
          <span className="muted" style={{ fontSize: 13 }}>
            {open.mine && !draft ? "You're in. Draw again to change it before it locks." : draft ? "Not saved yet." : ""}
          </span>
          {canEnter ? (
            <span className="row">
              {draft && (
                <button type="button" className="btn sm" onClick={() => daily.setDraft(null)}>
                  <Icon n="undo" /> Reset
                </button>
              )}
              <button type="button" className="btn sm pri" disabled={!draft || saving} onClick={daily.save}>
                {saving ? "Saving…" : open.mine ? "Update my entry" : "Enter"}
              </button>
            </span>
          ) : user && AUTH_MODE === "sim" ? (
            <span className="muted" style={{ fontSize: 13 }}>
              Entries need Google sign-in (the demo sign-in can't enter).
            </span>
          ) : (
            <button type="button" className="btn sm pri" onClick={account.signIn}>
              Sign in to enter
            </button>
          )}
        </div>
      </section>

      <section className="panel dy-card">
        <div className="dy-h">
          <span className="pill">{dayFmt.format(new Date(`${latest.day}T00:00:00Z`))}</span>
          <b>{L.phase === "live" ? "Playing out now" : L.phase === "scoring" ? "Scoring" : "Results"}</b>
          <span className="sp" />
          <span className="chipi">{L.players} players</span>
          {L.phase === "live" && <span className="chipi">Ends {localTime(L.endAt)}</span>}
        </div>
        <Compare mine={L.me?.shape ?? null} actual={L.actual} lockAt={L.lockAt} />
        <div className="cr-stats">
          <div>
            <small>Price at {localTime(L.lockAt)}</small>
            <b>{L.lockPrice ? `$${px(L.lockPrice, 2)}` : "–"}</b>
          </div>
          <div>
            <small>{L.phase === "settled" ? "Final move" : "Move so far"}</small>
            <b className={realEnd && realEnd.r >= 1 ? "g" : "l"}>{realEnd ? pct(realEnd.r - 1, 2) : "–"}</b>
          </div>
          <div tabIndex={0} data-tip="100 is a perfect match. A drawing that misses by 0.5% on average scores 50.">
            <small>
              Your accuracy
              <Ti />
            </small>
            <b>{L.me?.accuracy != null ? L.me.accuracy.toFixed(1) : "–"}</b>
          </div>
          <div>
            <small>Your rank</small>
            <b>{L.me?.rank ? `#${L.me.rank}` : L.me ? (L.phase === "settled" ? "–" : "pending") : "not in"}</b>
          </div>
        </div>
        {L.top.length > 0 && (
          <ol className="dy-top">
            {L.top.map((t) => (
              <li key={`${t.rank}-${t.handle}`} className={t.me ? "me" : ""}>
                <span className="cr-rank">{t.rank}</span>
                <b>{t.me ? "You" : `@${t.handle}`}</b>
                <span className="mono">{t.accuracy.toFixed(1)}</span>
              </li>
            ))}
          </ol>
        )}
        {L.phase !== "settled" && (
          <p className="fine" style={{ margin: 0 }}>
            Results are scored a few minutes after {localTime(L.endAt)} from 15-minute closes.
          </p>
        )}
      </section>
    </>
  );
}
