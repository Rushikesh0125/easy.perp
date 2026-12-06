/* The trade preview as one picture: a price ladder with every level on it, then bars and dots instead of tables.
   Every control the old panel had is still here: drag or arrow-key the exit and targets, add and remove targets,
   reset the exit, switch entry between now and the dip, and read each signal. */
import { clock, type Market, type Signal, type Trade, typicalMove } from "@easyperp/core";
import { useRef, useState } from "react";
import type { TradeView } from "../lib/view";
import { actions, type Read, streakDays } from "../store";
import { Icon, Ti } from "./Icons";

const NO_DIP_TIP =
  "Live trades enter at the current price. Jupiter can't hold an order until the price dips, so use a wider exit instead.";

type Scale = { lo: number; hi: number };

export function Ladder(p: { c: Trade; m: Market; V: TradeView; draw: boolean; live: boolean; phone: boolean }) {
  const { c, m, V } = p;
  const H = p.phone ? 200 : 236;
  const box = useRef<HTMLDivElement>(null);
  // While a handle is dragged the scale stays put, so the row follows the pointer instead of running away.
  const [frozen, setFrozen] = useState<Scale | null>(null);
  const E = c.entry;
  const typ = typicalMove(m.vol4h, c.tEnd);
  const band: [number, number] = [E * (1 - typ), E * (1 + typ)];
  const dipP = V.dip && c.entryMode === "now" && c.dip ? c.dip.p : null;
  const last = c.targets.length - 1;
  const all = [...c.targets.map((t) => t.p), E, c.stop, ...band, ...(dipP != null ? [dipP] : [])];
  const lo0 = Math.min(...all),
    hi0 = Math.max(...all),
    pad = (hi0 - lo0) * 0.07 || E * 0.002;
  const sc = frozen ?? { lo: lo0 - pad, hi: hi0 + pad };
  const y = (pr: number) => Math.max(0, Math.min(H, ((sc.hi - pr) / (sc.hi - sc.lo)) * H));
  const pct = (pr: number) =>
    `${(Math.abs(pr - E) / E) * 100 >= 10 ? ((Math.abs(pr - E) / E) * 100).toFixed(0) : ((Math.abs(pr - E) / E) * 100).toFixed(1)}%`;
  const fx = (pr: number) => pr.toFixed(m.dp);
  const stretch = Math.abs(c.target - E) / E / typ;

  const drag = (which: "exit" | number) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const s = sc;
    setFrozen(s);
    actions.pushUndo();
    const move = (ev: PointerEvent) => {
      const r = box.current!.getBoundingClientRect();
      let pr = s.hi - ((ev.clientY - r.top) / H) * (s.hi - s.lo);
      pr = Math.max(s.lo, Math.min(s.hi, pr));
      // Keep each level on its own side of the entry.
      const min = E * 0.0015;
      if (which === "exit") pr = c.g > 0 ? Math.min(pr, E - min) : Math.max(pr, E + min);
      else pr = c.g > 0 ? Math.max(pr, E + min) : Math.min(pr, E - min);
      actions.setLevel(which, pr);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setFrozen(null);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const keys = (which: "exit" | number) => (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const upKey = e.key === "ArrowUp";
    if (which === "exit") return actions.nudgeExit((upKey ? -1 : 1) * c.g);
    if (which === last) return actions.nudgeTarget(upKey ? 1 : -1);
    actions.pushUndo();
    actions.setLevel(which, c.targets[which]!.p * (1 + (upKey ? 1 : -1) * 0.002));
  };

  const zone = (a: number, b: number, cls: string) => (
    <i className={`lz ${cls}`} style={{ top: Math.min(y(a), y(b)), height: Math.abs(y(a) - y(b)) }} />
  );
  const bandTop = y(band[1]),
    bandBot = y(band[0]);
  const rows = [c.targets.map((t) => y(t.p)), y(E), y(c.stop)].flat();
  const near = (ly: number) => rows.some((ry) => Math.abs(ry - ly) < 20) || (dipP != null && Math.abs(y(dipP) - ly) < 20);
  const bandLbl = [bandTop + 12, bandBot - 4].find((ly) => !near(ly));
  // The dip line only gets its own row when it has room; otherwise the same choice is a chip under the ladder.
  const dipRow = dipP != null && Math.abs(y(dipP) - y(c.stop)) >= 26 && Math.abs(y(dipP) - y(E)) >= 26;
  const dipTip = p.live ? NO_DIP_TIP : V.tipFixDip || (dipP != null ? `Wait for ${fx(dipP)}, then enter.` : "");

  return (
    <div className={`lad ${frozen ? "dragging" : ""}`}>
      <div className="lad-box" ref={box} style={{ height: H }}>
        <i className="lband" style={{ top: bandTop, height: bandBot - bandTop }} aria-hidden="true" />
        {bandLbl != null && (
          <span className="lband-l" style={{ top: bandLbl }} aria-hidden="true">
            usual {V.timeS} move ±{(typ * 100).toFixed(1)}%
          </span>
        )}
        <i className="lsp" aria-hidden="true" />
        {zone(c.target, E, "g")}
        {zone(E, c.stop, "l")}
        {dipRow && dipP != null && (
          <button
            type="button"
            className="lr dipr"
            style={{ top: y(dipP) }}
            disabled={p.live}
            onClick={() => actions.setEntry("dip")}
            data-tip={dipTip}
          >
            <span className="lp">{fx(dipP)}</span>
            <i className="lk" />
            <span className="ll">Wait for the dip? Tap</span>
          </button>
        )}
        {c.targets.map((t, i) => {
          const canDrag = i < last || p.draw;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: targets stay in order; the index is their identity while one is dragged
            <div key={`t${i}`} className="lrw" style={{ top: y(t.p) }}>
              <div
                className={`lr tgt ${canDrag ? "drag" : ""}`}
                role="slider"
                tabIndex={0}
                aria-label={c.targets.length > 1 ? `Target ${i + 1}` : "Target"}
                aria-valuenow={+fx(t.p)}
                aria-valuetext={`$${fx(t.p)}`}
                onPointerDown={canDrag ? drag(i) : undefined}
                onKeyDown={keys(i)}
                data-tip={
                  i === last
                    ? V.tipTarget
                    : `Closes ${Math.round(t.share * 100)}% of the position at $${fx(t.p)}. Drag to move it.`
                }
              >
                <span className="lp">{fx(t.p)}</span>
                <i className="lk" />
                <span className="ll">
                  {c.targets.length > 1 ? `Target ${i + 1}` : "Target"} · +{pct(t.p)}
                  {c.targets.length > 1 && <small> · {Math.round(t.share * 100)}%</small>}
                </span>
                {i === last && <b className="la g">{V.gainShort}</b>}
              </div>
              {i < last && (
                <button
                  type="button"
                  className="lx"
                  onClick={() => actions.removeTarget(i)}
                  aria-label={`Remove target ${i + 1}`}
                >
                  ×
                </button>
              )}
              {i === last && stretch > 1.2 && (
                <span
                  className="lstretch"
                  tabIndex={0}
                  data-tip={`Reaching this needs about ${stretch.toFixed(1)}× the usual ${V.timeS} move. Drag it into the blue band, or allow more time.`}
                >
                  needs {stretch.toFixed(1)}× usual move
                </span>
              )}
            </div>
          );
        })}
        <div className="lrw" style={{ top: y(E) }}>
          <div className="lr ent">
            <span className="lp">{fx(E)}</span>
            <i className="lk" />
            <span className="ll">{V.entryKind}</span>
          </div>
          {c.entryMode === "dip" && (
            <button
              type="button"
              className="lnow link"
              onClick={() => actions.setEntry("now")}
              data-tip="Buy now at the market price."
            >
              Enter now instead
            </button>
          )}
        </div>
        <div className="lrw" style={{ top: y(c.stop) }}>
          <div
            className="lr ext drag"
            role="slider"
            tabIndex={0}
            aria-label="Exit"
            aria-valuenow={+fx(c.stop)}
            aria-valuetext={`$${fx(c.stop)}`}
            onPointerDown={drag("exit")}
            onKeyDown={keys("exit")}
            data-tip={`${V.tipExit} Drag it, or use the arrow keys. A wider exit makes the position smaller.`}
          >
            <span className="lp">{fx(c.stop)}</span>
            <i className="lk" />
            <span className="ll">Exit · −{pct(c.stop)}</span>
            <b className="la l">{V.lossShort}</b>
          </div>
          {c.customExit && (
            <button type="button" className="lreset link" onClick={actions.resetExit} data-tip="Back to the suggested exit">
              ↺
            </button>
          )}
        </div>
      </div>
      <div
        className="lforced"
        tabIndex={0}
        data-tip={`If the price reaches ${V.mapF}, the venue closes the trade and keeps the ${V.collShort} collateral, before your exit can help. Lower leverage moves it further away.`}
      >
        <span className="lp">{V.mapF}</span>
        <span className="ll">↓ Forced close, far away</span>
        <span className="la">−{V.collShort}</span>
      </div>
      <div className="lad-acts">
        {c.targets.length < 4 && (
          <button
            type="button"
            className="chip sm"
            onClick={actions.addTarget}
            data-tip="Add a target between entry and your last target. The position closes in equal parts at each target."
          >
            + Target
          </button>
        )}
        {dipP != null && !dipRow && (
          <button type="button" className="chip sm" disabled={p.live} onClick={() => actions.setEntry("dip")} data-tip={dipTip}>
            Wait for the dip ({fx(dipP)})
          </button>
        )}
        {V.conflict && (
          <>
            <span className="cflag" tabIndex={0} data-tip={V.tipConflict}>
              <Icon n="warn" /> Exit inside your dip
            </span>
            <button type="button" className="chip sm" onClick={actions.setExitWide} data-tip={V.tipFixWide}>
              Wider exit
            </button>
          </>
        )}
        {c.exitPastForced && (
          <span
            className="cflag"
            tabIndex={0}
            data-tip="The forced close would happen before this exit. Move the exit closer or lower the leverage."
          >
            <Icon n="warn" /> Exit past forced close
          </span>
        )}
      </div>
    </div>
  );
}

/** Win against loss as one bar: the green share is what you stand to win. */
export function RatioBar({ c, V }: { c: Trade; V: TradeView }) {
  const win = Math.max(0, c.net),
    tot = Math.max(win + c.loss, 0.01);
  return (
    <div className="rbar" tabIndex={0} data-tip={V.tipRR}>
      <div className="rb-track" aria-hidden="true">
        <i className="g" style={{ flexGrow: Math.max(0.02, win / tot) }} />
        <i className="l" style={{ flexGrow: c.loss / tot }} />
      </div>
      <div className="rb-cap">
        <span>
          <b>{V.rr}</b> more to win than to lose
          <Ti />
        </span>
        <span>win : lose</span>
      </div>
    </div>
  );
}

/** One dot per signal: tap a dot to read it. */
export function SignalDots(p: { sigs: Signal[]; label?: string; ai?: { on: boolean; summary?: string | null } }) {
  const [sel, setSel] = useState(0);
  const i = Math.min(sel, Math.max(0, p.sigs.length - 1));
  const cur = p.sigs[i];
  const agree = p.sigs.filter((s) => s.t === "g").length;
  if (!p.sigs.length) return null;
  return (
    <div className="sdots">
      <div className="sd-row">
        <div className="sd-dots" role="group" aria-label="Signals">
          {p.sigs.map((s, k) => (
            <button
              type="button"
              key={s.h}
              className={`sd ${s.t} l${s.l}`}
              aria-pressed={k === i}
              aria-label={`${s.h}, ${s.t === "g" ? "supports" : "challenges"} your trade, strength ${s.l} of 5`}
              onClick={() => setSel(k)}
            >
              <Icon n={s.t === "g" ? "check" : "x"} size={14} />
            </button>
          ))}
        </div>
        <span className="sd-sum">
          <b>
            {agree} of {p.sigs.length}
          </b>
          {p.label ?? "support you"}
        </span>
        {p.ai?.on && (
          <span
            className="aichip"
            tabIndex={0}
            data-tip={p.ai.summary ?? "Signals worded by Claude from the numbers above. Every number is checked."}
          >
            AI
          </span>
        )}
      </div>
      {cur && (
        <p className="sd-say" aria-live="polite">
          <b>{cur.h}.</b> {cur.tip} <span className="sd-str">Strength {cur.l}/5.</span>
        </p>
      )}
    </div>
  );
}

/** Costs as a share of the win, and the time from now to the end of the line. Tap for the details. */
export function CostTime(p: { c: Trade; V: TradeView; timed: boolean }) {
  const { c, V } = p;
  const [open, setOpen] = useState(false);
  const costs = c.fees + Math.max(0, c.carry);
  const share = c.gross > 0 ? costs / c.gross : 1;
  return (
    <div className="ctime">
      <button type="button" className="ct-cost" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="ct-bar" aria-hidden="true">
          <i style={{ width: `${Math.min(100, share * 100)}%` }} />
        </span>
        <span className="ct-txt">
          <span>
            Costs <b>{V.costs}</b> · {share >= 1 ? "more than" : `${Math.max(1, Math.round(share * 100))}% of`} the win
          </span>
          <span className="why-q">{open ? "Hide" : "Why?"}</span>
        </span>
      </button>
      {open && (
        <p className="ct-why">
          {V.tipCosts} Jupiter charges the borrow fee every hour the trade is open, on both longs and shorts. There is no funding
          rate.
        </p>
      )}
      <div className="ct-clock" aria-label={`From now to ${clock(c.tEnd)}`}>
        <span>Now</span>
        <span className="ct-line" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span
          data-tip={
            p.timed
              ? "The trade also closes when your line ends."
              : "Your line ends here. The trade stays open until a price above is reached or you close it."
          }
          tabIndex={0}
        >
          {clock(c.tEnd)}
        </span>
      </div>
    </div>
  );
}

/** Past calls marked right or wrong, this one pending, and the check-in streak. The reward is being right, not trading more. */
export function ReadRecord({ reads, days, sym, open = 0 }: { reads: Read[]; days: string[]; sym: string; open?: number }) {
  const recent = reads.slice(0, 4).reverse();
  const week = reads.filter((r) => r.at > Date.now() - 7 * 864e5);
  const right = week.filter((r) => r.right).length;
  const streak = streakDays(days);
  return (
    <div className="rrec">
      <span
        className="rr-marks"
        aria-label={`Your last ${recent.length} reads: ${recent.map((r) => (r.right ? "right" : "wrong")).join(", ") || "none yet"}.${open ? ` ${open} open ${open === 1 ? "trade" : "trades"} waiting.` : ""} This ${sym} read is pending.`}
      >
        {recent.map((r) => (
          <i
            key={r.at}
            className={r.right ? "y" : "n"}
            data-tip={`${r.sym} ${r.src === "practice" ? "practice round" : "trade"}: ${r.right ? "right" : "wrong"}`}
          >
            {r.right ? "✓" : "✕"}
          </i>
        ))}
        {Array.from({ length: Math.min(open, 3) }, (_, k) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholder marks
          <i key={`o${k}`} className="p o" data-tip={`${open} open ${open === 1 ? "trade" : "trades"} waiting for a result`}>
            ?
          </i>
        ))}
        <i className="p" data-tip={`This ${sym} read`}>
          ?
        </i>
      </span>
      <span className="rr-t">
        {week.length ? (
          <>
            <b>
              {right} of {week.length}
            </b>{" "}
            right this week
          </>
        ) : reads.length ? (
          "No reads this week yet"
        ) : (
          "Your first read"
        )}
      </span>
      {week.length >= 3 && right * 2 < week.length && (
        <button
          type="button"
          className="link fs-xs rr-prac"
          onClick={() => actions.setTab("practice")}
          data-tip="Most of this week's reads went the other way. A few free practice rounds cost nothing."
        >
          Practise first?
        </button>
      )}
      {streak > 0 && (
        <span
          className="rr-streak"
          tabIndex={0}
          data-tip="Days in a row you practised or looked at a trade's result. One a day, so trading more doesn't add to it."
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              fill="currentColor"
              d="M8.6 1.2c.3 2.1-.9 3.2-2 4.4C5.4 6.9 4 8.3 4 10.4 4 12.9 5.8 15 8 15s4-1.9 4-4.4c0-1.7-.9-2.9-1.6-3.6.1 1.1-.4 1.9-1.1 2.2.4-2.4-.1-5.3-.7-8z"
            />
          </svg>
          {streak} {streak === 1 ? "day" : "days"}
        </span>
      )}
    </div>
  );
}

/** What all open trades plus this one lose if every exit triggers, against the balance. Information, not a gate. */
export function RiskMeter(p: { open: number; add: number; balance: number }) {
  if (p.balance <= 0) return null;
  const f = (v: number) => `$${Math.round(v).toLocaleString()}`;
  const share = (p.open + p.add) / p.balance;
  return (
    <div
      className={`rmeter ${share > 0.25 ? "hi" : ""}`}
      tabIndex={0}
      data-tip="What you'd lose if every planned exit triggered: your open trades, plus this one. Fast moves can fill worse."
    >
      <div className="rm-track" aria-hidden="true">
        <i className="o" style={{ width: `${Math.min(100, (p.open / p.balance) * 100)}%` }} />
        <i className="t" style={{ width: `${Math.min(100, (p.add / p.balance) * 100)}%` }} />
      </div>
      <div className="rm-cap">
        <span>
          At risk {p.open > 0 && <>{f(p.open)} open + </>}
          <b>{f(p.add)} this trade</b>
        </span>
        <span>
          {Math.round(share * 100)}% of {f(p.balance)}
        </span>
      </div>
    </div>
  );
}
