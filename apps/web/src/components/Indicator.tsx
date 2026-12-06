/* Indicator picker for the chart header and the reading card under the chart. */
import { IND_KINDS, IND_NAME, type IndKind, type Projection, type Verdict } from "@easyperp/core";
import { useEffect, useRef, useState } from "react";
import type { IndData, IndState } from "../lib/indicator";
import { Skeleton } from "./Bits";
import { Icon } from "./Icons";

const BLURB: Record<IndKind, string> = {
  rsi: "Momentum: how stretched the move is",
  ema: "Trend: which way the averages point",
  bb: "Volatility: normal range around the average",
  macd: "Momentum: is the move speeding up",
};

export function IndPicker({ value, onChange }: { value: IndKind | null; onChange: (k: IndKind | null) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const pick = (k: IndKind | null) => {
    onChange(k);
    setOpen(false);
  };
  return (
    <div className="indpick" ref={ref}>
      <button
        type="button"
        className={`indbtn ${value ? "on" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={value ? `Indicator: ${IND_NAME[value]}. Change indicator` : "Add an indicator"}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon n="ind" />
        <span>{value ? IND_NAME[value] : "Indicator"}</span>
        <Icon n="chev" />
      </button>
      {open && (
        <div className="indmenu" role="menu" aria-label="Indicators">
          <p className="indmenu-h">AI applies it with the right settings for this candle size and explains how to read it.</p>
          {IND_KINDS.map((k) => (
            <button
              type="button"
              key={k}
              role="menuitemradio"
              aria-checked={value === k}
              className={value === k ? "on" : ""}
              onClick={() => pick(k)}
            >
              <b>{IND_NAME[k]}</b>
              <small>{BLURB[k]}</small>
            </button>
          ))}
          {value && (
            <button type="button" role="menuitem" className="none" onClick={() => pick(null)}>
              Remove indicator
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const REGIME: Record<string, { t: string; a: string }> = {
  up: { t: "Uptrend", a: "↗" },
  down: { t: "Downtrend", a: "↘" },
  range: { t: "Sideways", a: "↔" },
};
const WEIGHT: Record<string, { n: number; t: string }> = {
  low: { n: 1, t: "Low weight" },
  medium: { n: 2, t: "Medium weight" },
  high: { n: 3, t: "High weight" },
};
type F = Record<string, number | string | boolean>;
const num = (f: F, k: string) => Number(f[k]);
const pct = (v: number) => `${Math.max(0, Math.min(100, v))}%`;

/** A horizontal track with shaded zones, ticks and one value marker. Every zone and the value have text labels. */
function Track({
  marker,
  label,
  zone,
  ticks,
  ends,
  aria,
}: {
  marker: number;
  label: string;
  zone?: [number, number];
  ticks: { at: number; t: string; faint?: boolean }[];
  ends?: [string, string];
  aria: string;
}) {
  return (
    <div className="ig-track" role="img" aria-label={aria}>
      <div className="ig-bar">
        {zone && <span className="ig-zone" style={{ left: pct(zone[0]), width: pct(zone[1] - zone[0]) }} />}
        {ticks.map((k) => (
          <span key={k.t} className={`ig-tick ${k.faint ? "faint" : ""}`} style={{ left: pct(k.at) }}>
            <i>{k.t}</i>
          </span>
        ))}
        <span className="ig-mk" style={{ left: pct(marker) }}>
          <b>{label}</b>
        </span>
      </div>
      {ends && (
        <div className="ig-ends" aria-hidden="true">
          <span>{ends[0]}</span>
          <span>{ends[1]}</span>
        </div>
      )}
    </div>
  );
}

/** Filled dots out of `of`, with a caption: e.g. how often the averages crossed. */
function Dots({ n, of, label }: { n: number; of: number; label: string }) {
  return (
    <div className="ig-dots" role="img" aria-label={`${label}: ${n}`}>
      <span className="ig-dl">{label}</span>
      <span aria-hidden="true">
        {Array.from({ length: of }, (_x, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed dots
          <i key={i} className={i < n ? "f" : ""} />
        ))}
      </span>
      <b>{n}</b>
    </div>
  );
}

function Gauge({ d }: { d: IndData }) {
  const f = d.facts as F;
  if (d.kind === "rsi") {
    const v = num(f, "rsi_now"),
      lo = num(f, "zone_lower"),
      hi = num(f, "zone_upper");
    const state = v >= hi ? "stretched" : v <= lo ? "washed out" : "normal";
    return (
      <Track
        marker={v}
        label={`${v}`}
        zone={[lo, hi]}
        ticks={[
          { at: lo, t: String(lo) },
          { at: hi, t: String(hi) },
          ...(lo !== 30 ? [{ at: 30, t: "30", faint: true }] : []),
          ...(hi !== 70 ? [{ at: 70, t: "70", faint: true }] : []),
        ]}
        ends={["Weak", "Strong"]}
        aria={`RSI ${v}, ${state}. Normal range for this trend is ${lo} to ${hi}.`}
      />
    );
  }
  if (d.kind === "bb") {
    const b = num(f, "percent_b");
    const rank = num(f, "bandwidth_rank_pct");
    return (
      <div className="ig-row">
        <Track
          marker={(Math.max(-15, Math.min(115, b)) + 15) / 1.3}
          label={b > 100 ? "Above" : b < 0 ? "Below" : `${b}%`}
          zone={[15 / 1.3, 115 / 1.3]}
          ticks={[{ at: 65 / 1.3, t: "Mid" }]}
          ends={[`Lower ${f.lower}`, `Upper ${f.upper}`]}
          aria={`Price at ${b}% of the band width, from lower ${f.lower} to upper ${f.upper}.`}
        />
        <div className="ig-mini">
          <span className="ig-dl">Band width</span>
          <span className="ig-meter" aria-hidden="true">
            <i style={{ width: pct(rank) }} />
          </span>
          <b>{f.squeeze ? "Squeeze" : rank >= 70 ? "Wide" : "Normal"}</b>
        </div>
      </div>
    );
  }
  if (d.kind === "ema") {
    const p = num(f, "price"),
      a = num(f, "ema_fast"),
      s = num(f, "ema_slow");
    const lo = Math.min(p, a, s),
      hi = Math.max(p, a, s),
      span = hi - lo || 1;
    const at = (v: number) => 8 + ((v - lo) / span) * 84;
    return (
      <div className="ig-row">
        <div className="ig-track" role="img" aria-label={`Price ${p}, EMA ${f.fast_period} ${a}, EMA ${f.slow_period} ${s}.`}>
          <div className="ig-bar line">
            {[
              { v: s, t: `EMA ${f.slow_period}`, c: "slow" },
              { v: a, t: `EMA ${f.fast_period}`, c: "fast" },
              { v: p, t: "Price", c: "px" },
            ].map((m, i) => (
              <span key={m.c} className={`ig-pin ${m.c} ${i % 2 ? "dn" : ""}`} style={{ left: pct(at(m.v)) }}>
                <b>{m.t}</b>
              </span>
            ))}
          </div>
          <div className="ig-ends" aria-hidden="true">
            <span>Lower</span>
            <span>Higher</span>
          </div>
        </div>
        <Dots n={Math.min(6, num(f, "crosses_last_60_candles"))} of={6} label="Crosses (60)" />
      </div>
    );
  }
  // MACD: last histogram bars as a mini chart.
  const bars = (d.bars ?? []).slice(-28);
  const m = Math.max(1e-9, ...bars.map((q) => Math.abs(q.v)));
  const growing = !!f.histogram_growing;
  return (
    <div className="ig-row">
      <div
        className="ig-hist"
        role="img"
        aria-label={`MACD histogram, momentum ${growing ? "building" : "fading"}, ${f.above_zero ? "above" : "below"} zero.`}
      >
        <span className="ig-dl">Momentum</span>
        <span className="ig-bars" aria-hidden="true">
          {bars.map((q) => (
            <span key={q.t}>
              <i
                className={q.v >= 0 ? "up" : "dn"}
                style={{ height: `${Math.max(4, (Math.abs(q.v) / m) * 50)}%`, [q.v >= 0 ? "bottom" : "top"]: "50%" }}
              />
            </span>
          ))}
        </span>
        <b className={growing ? "g" : ""}>{growing ? "Building" : "Fading"}</b>
      </div>
      <Dots n={Math.min(6, num(f, "crosses_last_40_candles"))} of={6} label="Crosses (40)" />
    </div>
  );
}

export function IndCard({
  st,
  proj,
  verdict,
  compact = false,
  onClose,
}: {
  st: IndState;
  proj?: Projection | null;
  /** The verdict including the drawn line (defaults to the API's setup verdict). */
  verdict?: Verdict | null;
  /** Phone layout: starts folded to its headline so the chart keeps its height. */
  compact?: boolean;
  onClose: () => void;
}) {
  const openKey = `ep.indOpen.${compact ? "p" : "d"}`;
  const [open, setOpenRaw] = useState(() => {
    const v = localStorage.getItem(openKey);
    return v == null ? !compact : v === "1";
  });
  useEffect(() => {
    const v = localStorage.getItem(openKey);
    setOpenRaw(v == null ? !compact : v === "1");
  }, [openKey, compact]);
  const setOpen = (o: boolean) => {
    setOpenRaw(o);
    localStorage.setItem(openKey, o ? "1" : "0");
  };
  const d = st.data;
  if (!d) {
    if (st.error)
      return (
        <section className="indcard err" aria-label="Indicator">
          <p className="muted fs-s">{st.error}. Try again in a minute.</p>
          <button type="button" className="link fs-s" onClick={onClose}>
            Remove
          </button>
        </section>
      );
    return (
      <section className="indcard" aria-label="Indicator loading">
        <Skeleton rows={1} size="s" label="Applying indicator" />
      </section>
    );
  }
  const w = WEIGHT[d.reading.weight]!;
  const reg = REGIME[d.regime]!;
  const v = verdict !== undefined ? verdict : d.verdict;
  // The chip explains the setup; what the drawn line adds is listed under "Your line" only.
  const setupLine = d.verdict?.line ?? v?.line ?? "";
  const moved = !!(v && d.verdict && v.stance !== d.verdict.stance);
  const side = String(d.facts.trade_direction ?? "").startsWith("short") ? "short" : "long";
  const chip = v ? (
    <span
      className={`ind-vchip ${v.stance}`}
      tabIndex={0}
      data-tip={setupLine}
      aria-label={`Your ${side}: ${v.stance}, strength ${v.strength} of 5. ${setupLine}`}
    >
      <Icon n={v.stance === "agrees" ? "check" : v.stance === "disagrees" ? "x" : "warn"} size={14} />
      <span>
        Your {side}: <b>{v.stance === "mixed" ? "mixed" : v.stance}</b>
      </span>
      <span className="meter" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((i) => (
          <i key={i} className={i <= v.strength ? "f" : ""} />
        ))}
      </span>
    </span>
  ) : null;
  return (
    <section className={`indcard ${open ? "open" : "folded"}`} aria-label={`${d.label} reading`} aria-busy={st.loading}>
      <div className="ind-h">
        <b className="ind-name">{d.label}</b>
        <span className={`ind-reg ${d.regime}`}>
          <span aria-hidden="true">{reg.a}</span> {reg.t}
        </span>
        <span
          className="ind-w"
          tabIndex={0}
          data-tip={`How much this indicator deserves on these candles in this market. ${d.settingsWhy}`}
        >
          <span className="meter" aria-hidden="true">
            {[1, 2, 3].map((i) => (
              <i key={i} className={i <= w.n ? "f" : ""} />
            ))}
          </span>
          {w.t}
        </span>
        {d.source === "ai" && (
          <span
            className="aichip"
            tabIndex={0}
            data-tip="Worded by Claude from the computed values. Every number is checked against them."
          >
            AI
          </span>
        )}
        <button
          type="button"
          className="ind-tog ml-auto"
          aria-expanded={open}
          aria-controls="ind-body"
          onClick={() => setOpen(!open)}
        >
          {open ? "Less" : "More"}
          <Icon n="chev" size={14} />
        </button>
        <button type="button" className="ibtn ind-x" onClick={onClose} aria-label="Remove indicator">
          <Icon n="x" />
        </button>
      </div>
      <div className="ind-main">
        <p className="ind-head">{d.reading.headline}</p>
        {chip}
      </div>
      {open && (
        <div className="ind-body" id="ind-body">
          <Gauge d={d} />
          {proj?.checks.length ? (
            <div className="ind-line" aria-label="Your drawn line, read with this indicator">
              <span className="ig-dl">
                Your line
                {moved && v && <span className={`ind-moved ${v.stance}`}>Moves the verdict to {v.stance}</span>}
              </span>
              <ul>
                {proj.checks.map((c) => (
                  <li key={c.label} className={c.tone}>
                    <Icon n={c.tone === "g" ? "check" : c.tone === "r" ? "warn" : "eye"} size={14} />
                    <span>{c.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="ind-line-empty">
              <Icon n="pen" size={14} /> Draw a trade to see how this indicator reads your line.
            </p>
          )}
          <div className="ind-dd">
            <p className="ind-dont">
              <Icon n="x" size={14} />
              <span>
                <span className="sr-only">Don't: </span>
                {d.reading.dont}
              </span>
            </p>
            <p className="ind-do">
              <Icon n="check" size={14} />
              <span>
                <span className="sr-only">Do: </span>
                {d.reading.do}
              </span>
            </p>
          </div>
          <details className="ind-why">
            <summary>Why</summary>
            <p>{d.reading.read}</p>
            <p>
              <b>Common mistake: </b>
              {d.reading.mistake}
            </p>
            {setupLine && (
              <p>
                <b>Your trade: </b>
                {setupLine}
              </p>
            )}
            <p className="muted">{d.settingsWhy}</p>
          </details>
        </div>
      )}
    </section>
  );
}
