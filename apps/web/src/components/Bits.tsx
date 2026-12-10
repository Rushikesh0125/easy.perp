/* Shared visual-first building blocks: metric tiles, reward:risk bar, price map, signals. */

import { type Signal, type VenueId, venueById } from "@easyperp/core";
import { useEffect, useRef, useState } from "react";
import { chainName, useNetwork } from "../lib/network";
import { Icon, Ti } from "./Icons";

/** A button that asks once more before a destructive action. The confirm and cancel buttons replace it in place;
 *  moving focus away or pressing Escape backs out. */
export function ConfirmButton(p: {
  className?: string;
  children: React.ReactNode;
  confirm: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  const yes = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const wasArmed = useRef(false);
  useEffect(() => {
    if (armed) yes.current?.focus();
    else if (wasArmed.current) first.current?.focus();
    wasArmed.current = armed;
  }, [armed]);
  if (!armed)
    return (
      <button type="button" ref={first} className={p.className} disabled={p.disabled} onClick={() => setArmed(true)}>
        {p.children}
      </button>
    );
  return (
    <span
      className="confirm"
      role="group"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setArmed(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setArmed(false);
        }
      }}
    >
      <button
        type="button"
        ref={yes}
        className="btn sm danger"
        onClick={() => {
          setArmed(false);
          p.onConfirm();
        }}
      >
        {p.confirm}
      </button>
      <button type="button" className="btn sm" onClick={() => setArmed(false)}>
        Cancel
      </button>
    </span>
  );
}

/** Which venue a position is on. The one place the venue is named on a position: card headers and receipts. */
export function VenueTag({ v }: { v: VenueId }) {
  const V = venueById(v);
  return (
    <span className={`vtag ${v}`} tabIndex={0} data-tip={`On ${V.label}, ${chainName(useNetwork.getState().test)}.`}>
      {V.label.replace(/ Perps$/, "")}
    </span>
  );
}

export function Metrics(p: {
  big?: boolean;
  commit: string;
  gain: string;
  loss: string;
  tips?: { commit?: string; target?: string; exit?: string };
  labels?: [string, string, string];
  cls?: [string, string, string];
}) {
  const [a, b, c] = p.labels ?? ["You commit", "At target", "At exit"];
  const [ca, cb, cc] = p.cls ?? ["", "g", "l"];
  return (
    <div className={`kn ${p.big ? "big" : ""}`}>
      <div tabIndex={0} data-tip={p.tips?.commit}>
        <small>
          {a}
          {p.tips?.commit && <Ti />}
        </small>
        <b className={ca}>{p.commit}</b>
      </div>
      <div tabIndex={0} data-tip={p.tips?.target}>
        <small>
          {b}
          {p.tips?.target && <Ti />}
        </small>
        <b className={cb}>{p.gain}</b>
      </div>
      <div tabIndex={0} data-tip={p.tips?.exit}>
        <small>
          {c}
          {p.tips?.exit && <Ti />}
        </small>
        <b className={cc}>{p.loss}</b>
      </div>
    </div>
  );
}

export function OddsBar({ rr, tip }: { rr: string; tip: string }) {
  return (
    <div className="obar" tabIndex={0} data-tip={tip}>
      <div className="ob-track">
        <span className="ob-l" />
        <span className="ob-g" />
        <span className="ob-z" />
      </div>
      <div className="ob-cap">
        <span className="l">▼ Risk</span>
        <span>
          <b>{rr}</b> reward : risk
          <Ti />
        </span>
        <span className="g">Reward ▲</span>
      </div>
    </div>
  );
}

export function PriceMap(p: { tip: string; entryKind: string; e: string; t: string; f: string; s: string; now?: boolean }) {
  return (
    <div className="pmap" tabIndex={0} data-tip={p.tip}>
      <div className="pm-top">
        <span className="lbe">
          <small>{p.entryKind}</small>
          <b>{p.e}</b>
        </span>
        <span className="lbt">
          <small>Target</small>
          <b>{p.t}</b>
        </span>
      </div>
      <div className="pm-track">
        <span className="pm-dash" />
        <span className="pm-red" />
        <span className="pm-grn" />
        <i className="pm f" />
        <i className="pm s" />
        <i className="pm e" />
        <i className="pm t" />
        {p.now && <i className="pm n" />}
      </div>
      <div className="pm-bot">
        <span className="lbf">
          <small>Forced close</small>
          <b>{p.f}</b>
        </span>
        <span className="lbs">
          <small>Exit</small>
          <b>{p.s}</b>
        </span>
      </div>
    </div>
  );
}

export function SignalTiles({ sigs }: { sigs: Signal[] }) {
  return (
    <>
      {sigs.map((s) => (
        <div
          key={s.h}
          className={`sig ${s.t} l${s.l}`}
          tabIndex={0}
          data-tip={`${s.tip} Strength ${s.l}/5.`}
          aria-label={`${s.h}, ${s.t === "g" ? "supports" : "challenges"} your trade, strength ${s.l} of 5`}
        >
          <span className="sh">{s.h}</span>
          <span className="meter" aria-hidden="true">
            {[1, 2, 3, 4, 5].map((i) => (
              <i key={i} className={i <= s.l ? "f" : ""} />
            ))}
          </span>
        </div>
      ))}
    </>
  );
}

/** "↘ $95.60 ↗ $106.00 · 4h": the drawn trade in one glance. */
export function Interp({
  v,
  style,
}: {
  v: { up: boolean; dip: string | null; target: string; dur: string; quick: boolean };
  style?: React.CSSProperties;
}) {
  const a = (up: boolean) => <i className={`arw ${up ? "up" : "dn"}`}>{up ? "↗" : "↘"}</i>;
  return (
    <span style={{ display: "contents", ...style }}>
      {v.quick ? (
        <>
          {a(v.up)}
          <b>{v.up ? "Up" : "Down"}</b>
        </>
      ) : v.dip ? (
        <>
          {a(!v.up)}
          {v.dip}
          {a(v.up)}
          <b>{v.target}</b>
        </>
      ) : (
        <>
          {a(v.up)}
          <b>{v.target}</b>
        </>
      )}
      <span className="when">{v.dur}</span>
    </span>
  );
}

export function DrawTools(p: {
  tool: "draw" | "move";
  canUndo: boolean;
  canClear: boolean;
  onTool: (t: "draw" | "move") => void;
  onUndo: () => void;
  onClear: () => void;
}) {
  return (
    <>
      <button
        type="button"
        className={`tbtn draw ${p.tool === "draw" ? "on" : ""}`}
        aria-pressed={p.tool === "draw"}
        onClick={() => p.onTool("draw")}
        aria-label="Draw trade"
      >
        <Icon n="pen" />
        <span>Draw</span>
      </button>
      <button
        type="button"
        className={`tbtn ic ${p.tool === "move" ? "on" : ""}`}
        aria-pressed={p.tool === "move"}
        onClick={() => p.onTool("move")}
        aria-label="Move chart"
        data-tip="Move the chart"
      >
        <Icon n="move" />
        <span>Move</span>
      </button>
      <button type="button" className="tbtn ic" disabled={!p.canUndo} onClick={p.onUndo} aria-label="Undo" data-tip="Undo">
        <Icon n="undo" />
        <span>Undo</span>
      </button>
      <button
        type="button"
        className="tbtn ic"
        disabled={!p.canClear}
        onClick={p.onClear}
        aria-label="Clear and redraw"
        data-tip="Clear and redraw"
      >
        <Icon n="clear" />
        <span>Clear</span>
      </button>
    </>
  );
}

/** A labelled fact with its explanation one tap away, inline (works on touch, unlike a hover tooltip). */
export function Why({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <details className="why">
      <summary>
        <span className="why-l">{label}</span>
        <span className="why-q">Why?</span>
      </summary>
      <p>{children}</p>
    </details>
  );
}

/** Placeholder blocks shown while data loads; the container carries aria-busy. */
export function Skeleton({ rows = 3, size = "m", label = "Loading" }: { rows?: number; size?: "s" | "m" | "l"; label?: string }) {
  return (
    <div className={`skel ${size}`} aria-busy="true" aria-label={label} role="status">
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
        <span key={i} className="skel-b" />
      ))}
    </div>
  );
}
