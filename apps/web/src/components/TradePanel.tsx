/* The trade panel's two building blocks: the size box (always open, since every trade needs a size) and the
   rows under it (setup ideas, analysis, leverage and risk), one open at a time. */
import { type Market, money, px, type Trade } from "@easyperp/core";
import { type ReactNode, useState } from "react";
import type { TradeView } from "../lib/view";
import { actions, bal, useApp, VENUE } from "../store";
import { Icon, type IconName } from "./Icons";

const LOSS_STEPS = [5, 10, 15, 20, 25, 35, 50, 75, 100, 150, 200, 300, 500, 750, 1000];

/** Size by amount (collateral) or by the most you'd lose at the exit, with the win and loss it gives right under it. */
export function SizeBox({ c, m, V }: { c: Trade; m: Market; V: TradeView }) {
  const size = useApp((s) => s.size);
  const budget = useApp((s) => s.budget);
  const balance = useApp((s) => bal(s));
  const [draft, setDraft] = useState<string | null>(null);
  const byLoss = size == null;
  const val = byLoss ? budget : Math.round(c.coll);
  const commit = () => {
    if (draft == null) return;
    const n = Number.parseFloat(draft.replace(/[^0-9.]/g, ""));
    setDraft(null);
    if (n > 0) (byLoss ? actions.setBudget : actions.setSize)(n);
  };
  const step = (d: 1 | -1) => {
    if (!byLoss) return actions.nudgeSize(d);
    const next = d > 0 ? LOSS_STEPS.find((x) => x > budget) : [...LOSS_STEPS].reverse().find((x) => x < budget);
    if (next != null) actions.setBudget(next);
  };
  const maxAmt = Math.max(VENUE.minCollateral, Math.floor(balance));
  const chips: { label: string; on: boolean; pick: () => void }[] = byLoss
    ? [10, 25, 50, 100]
        .filter((v) => v <= balance)
        .map((v) => ({ label: `$${v}`, on: budget === v, pick: () => actions.setBudget(v) }))
    : [
        ...[50, 100, 250, 500]
          .filter((v) => v < maxAmt)
          .map((v) => ({ label: `$${v}`, on: Math.round(c.coll) === v, pick: () => actions.setSize(v) })),
        { label: "Max", on: Math.round(c.coll) >= maxAmt, pick: () => actions.setSize(maxAmt) },
      ];
  const pct = (p: number) => ((Math.abs(p - c.entry) / c.entry) * 100).toFixed(1);
  const capNote = c.cap === "bal" ? " · limited by your balance" : c.cap === "vol" ? " · largest size here" : "";
  const sub = byLoss
    ? `Puts in ${money(c.coll, 0)} at ${c.lev}×${capNote}`
    : `Controls ${money(c.E, 0)} of ${m.sym} at ${c.lev}×${capNote}`;
  return (
    <section className="szbox" aria-label="Trade size">
      <div className="szb-top">
        <div className="szb-mode" role="group" aria-label="Size by">
          <button type="button" aria-pressed={!byLoss} onClick={() => byLoss && actions.setSize(c.coll)}>
            Amount
          </button>
          <button
            type="button"
            aria-pressed={byLoss}
            onClick={() => !byLoss && actions.setBudget(Math.max(1, Math.round(c.loss)))}
            data-tip="Pick the most you'd lose if your exit triggers, fees included. The size follows from it."
          >
            Max loss
          </button>
        </div>
        <span className="szb-bal">Balance {money(balance, 0)}</span>
      </div>
      <div className="szb-val">
        <button type="button" className="szb-step" onClick={() => step(-1)} aria-label={byLoss ? "Lower max loss" : "Smaller trade"}>
          −
        </button>
        <div className="szb-num">
          <label htmlFor="szb-in">{byLoss ? "Lose at most" : "Put in"}</label>
          <input
            id="szb-in"
            inputMode="decimal"
            autoComplete="off"
            value={draft ?? `$${val}`}
            onFocus={(e) => {
              setDraft(String(val));
              requestAnimationFrame(() => e.target.select());
            }}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setDraft(null);
                e.currentTarget.blur();
              }
            }}
          />
          <small>{sub}</small>
        </div>
        <button type="button" className="szb-step" onClick={() => step(1)} aria-label={byLoss ? "Raise max loss" : "Bigger trade"}>
          +
        </button>
      </div>
      {chips.length > 0 && (
        <div className="szb-chips" role="group" aria-label="Quick amounts">
          {chips.map((k) => (
            <button type="button" key={k.label} aria-pressed={k.on} onClick={k.pick}>
              {k.label}
            </button>
          ))}
        </div>
      )}
      {V.belowMin && (
        <p className="szb-warn" role="status">
          <Icon n="warn" size={14} /> Under the {money(VENUE.minCollateral, 0)} minimum. Raise the size.
        </p>
      )}
      <div className="szb-out">
        <div className="g" tabIndex={0} data-tip={V.tipTarget}>
          <span>Win at target</span>
          <b>{V.gainShort}</b>
          <small>
            +{pct(c.target)}% · ${px(c.target, m.dp)}
          </small>
        </div>
        <div className="l" tabIndex={0} data-tip={V.tipExit}>
          <span>Lose at exit</span>
          <b>{V.lossShort}</b>
          <small>
            −{pct(c.stop)}% · ${px(c.stop, m.dp)}
          </small>
        </div>
      </div>
    </section>
  );
}

export type RowId = "ideas" | "analysis" | "risk";

/** One row: closed it shows its answer in a line; open it shows the detail. */
export function PanelRow(p: {
  id: RowId;
  open: boolean;
  onToggle: () => void;
  icon: IconName;
  tone?: "warn" | "g" | "";
  title: string;
  sum: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`prow ${p.open ? "open" : ""}`}>
      <button type="button" className="prow-h" aria-expanded={p.open} aria-controls={`prow-${p.id}`} onClick={p.onToggle}>
        <span className={`prow-ic ${p.tone ?? ""}`}>
          <Icon n={p.icon} />
        </span>
        <span className="prow-t">
          <b>{p.title}</b>
          <small className={p.tone ?? ""}>{p.sum}</small>
        </span>
        <span className="prow-chev">
          <Icon n="chev" />
        </span>
      </button>
      {p.open && (
        <div className="prow-b" id={`prow-${p.id}`}>
          {p.children}
        </div>
      )}
    </div>
  );
}
