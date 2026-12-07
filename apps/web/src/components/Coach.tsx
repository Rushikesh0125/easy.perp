/* Trade coach panel: what the drawn line asks of the market, then the same trade set up other ways,
   compared on the same numbers. "Use this" applies one change; undo brings the previous setup back. */
import { type LineNote, money, type OptionStats, TAG_LABEL, type TradeOption } from "@easyperp/core";
import { useState } from "react";
import { useCoach } from "../lib/coach";
import { actions } from "../store";
import { Icon, Ti } from "./Icons";

const r1 = (v: number) => Math.round(v * 10) / 10;

/** One price scale for every card, in % from entry: against you to the left, in your favour to the right. The forced
 *  close can sit far out (30%+), so the scale is sized on exits and targets and a far forced close pins to the edge. */
interface Scale {
  lo: number;
  hi: number;
  x: (pct: number) => number;
}
function sharedScale(options: TradeOption[]): Scale {
  const lo = Math.max(...options.map((o) => o.stats.exitPct)) * 1.45;
  const hi = Math.max(...options.flatMap((o) => o.stats.targetPcts.map((t) => t.pct))) * 1.12;
  const span = lo + hi || 1;
  // Returns a left offset in %; negative pct = against you.
  return { lo, hi, x: (pct) => Math.min(100, Math.max(0, ((pct + lo) / span) * 100)) };
}

type Tone = "g" | "l" | "n";
/** Only what this option changes compared with your setup, as short chips. */
function deltas(s: OptionStats, b: OptionStats, cur: boolean): { text: string; tone: Tone }[] {
  const out: { text: string; tone: Tone }[] = [];
  const moved = (a: number, z: number, rel: number) => Math.abs(a - z) > rel * Math.max(1e-9, Math.abs(z));
  if (cur) {
    out.push({ text: `Exit ${r1(s.exitPct)}% away`, tone: s.exitInMoves < 0.6 ? "l" : "n" });
    out.push({ text: `${s.lev}× · ${money(s.coll, 0)} collateral`, tone: "n" });
    return out;
  }
  if (s.waits && !b.waits) out.push({ text: "Waits for the dip · may not fill", tone: "l" });
  if (moved(s.exitPct, b.exitPct, 0.05))
    out.push({ text: `Exit ${r1(b.exitPct)}% → ${r1(s.exitPct)}%`, tone: s.exitPct > b.exitPct ? "g" : "l" });
  if (s.earlyShare > 0 && b.earlyShare === 0)
    out.push({ text: `${Math.round(s.earlyShare * 100)}% closes at midpoint`, tone: "n" });
  if (moved(s.forcedPct, b.forcedPct, 0.1))
    out.push({
      text: `Forced close ${r1(b.forcedPct)}% → ${r1(s.forcedPct)}%`,
      tone: s.forcedPct > b.forcedPct ? "g" : "l",
    });
  if (moved(s.size, b.size, 0.01)) out.push({ text: `Position ${money(b.size, 0)} → ${money(s.size, 0)}`, tone: "n" });
  else if (moved(s.coll, b.coll, 0.01)) out.push({ text: `Collateral ${money(s.coll, 0)}`, tone: "n" });
  return out.slice(0, 3);
}

function OptionCard({ o, base, scale, take }: { o: TradeOption; base: OptionStats; scale: Scale; take: string }) {
  const s = o.stats;
  const cur = o.id === "current";
  const { x } = scale;
  const ex = x(-s.exitPct);
  const en = x(0);
  const tgts = s.targetPcts.map((t) => ({ ...t, at: x(t.pct) }));
  const last = tgts[tgts.length - 1]!;
  const forcedFar = s.forcedPct > scale.lo;
  const fx = x(-s.forcedPct);
  // Your setup's exit and target as faint ghosts, so a change reads as movement.
  const ghostE = cur ? null : x(-base.exitPct);
  const ghostT = cur ? null : x(base.targetPcts[base.targetPcts.length - 1]?.pct ?? 0);
  const rrUp = s.rr > base.rr * 1.03,
    rrDown = s.rr < base.rr * 0.97;
  const summary = `${o.title}. Gain ${money(s.gain, 0)} at target, loss ${money(s.loss, 0)} at exit, ${r1(s.rr)} times reward to risk. ${take}`;
  return (
    <article className={`copt cv ${cur ? "on" : ""}`} aria-label={summary}>
      <div className="copt-h">
        <b>{o.title}</b>
        <span className="cv-why" tabIndex={0} data-tip={take} aria-label="Why">
          <Ti />
        </span>
        <span className={`cv-rr ${cur ? "" : rrUp ? "g" : rrDown ? "l" : ""}`} title="Reward to risk">
          {r1(s.rr)}×{!cur && (rrUp ? " ▲" : rrDown ? " ▼" : "")}
          <small>R/R</small>
        </span>
      </div>
      <div className="cv-map" aria-hidden="true">
        <div className="cv-track">
          <span className="cv-loss" style={{ left: `${ex}%`, width: `${en - ex}%` }} />
          <span className="cv-gain" style={{ left: `${en}%`, width: `${last.at - en}%` }} />
          {ghostE != null && Math.abs(ghostE - ex) > 1 && <i className="cv-ghost" style={{ left: `${ghostE}%` }} />}
          {ghostT != null && Math.abs(ghostT - last.at) > 1 && <i className="cv-ghost" style={{ left: `${ghostT}%` }} />}
          <i className={`cv-x ${forcedFar ? "far" : ""}`} style={{ left: `${fx}%` }}>
            ×{forcedFar && <small>{r1(s.forcedPct)}%</small>}
          </i>
          <i className="cv-e" style={{ left: `${ex}%` }} />
          <i className={`cv-n ${s.waits ? "wait" : ""}`} style={{ left: `${en}%` }} />
          {tgts.map((t) => (
            <i key={t.pct} className={`cv-t ${t === last ? "" : "part"}`} style={{ left: `${t.at}%` }} />
          ))}
        </div>
        <div className="cv-labels">
          <span className="l" style={{ left: `${ex}%` }}>
            −{money(s.loss, 0)}
          </span>
          <span className="g" style={{ left: `${last.at}%` }}>
            +{money(s.gain, 0)}
          </span>
        </div>
      </div>
      <div className="cv-foot">
        <span className="cv-chips">
          {o.tags.map((t) => (
            <span key={t} className="ctag">
              {TAG_LABEL[t]}
            </span>
          ))}
          {deltas(s, base, cur).map((d) => (
            <span key={d.text} className={`cv-chip ${d.tone}`}>
              {d.text}
            </span>
          ))}
        </span>
        {cur ? (
          <span className="copt-cur">Current</span>
        ) : (
          <button type="button" className="btn sm" onClick={() => actions.applyOption(o.patch, o.title)}>
            Use
          </button>
        )}
      </div>
      {o.warn && (
        <span className="cflag">
          <Icon n="warn" /> {o.warn}
        </span>
      )}
    </article>
  );
}

export function Coach({
  notes,
  options,
  payload,
}: {
  notes: LineNote[];
  options: TradeOption[];
  payload: Record<string, unknown> | null;
}) {
  // Claude's wording is only asked for once the comparison is opened; until then the rule text shows.
  const [asked, setAsked] = useState(false);
  const ai = useCoach(asked ? payload : null);
  const aiOn = ai?.source === "ai";
  const shown = aiOn && ai.notes.length >= 2 ? ai.notes : notes;
  if (!options.length) return null;
  const base = (options.find((o) => o.id === "current") ?? options[0]!).stats;
  const scale = sharedScale(options);
  // One lead line: the biggest issue with the line (a real conflict wins), then why another setup is worth a look.
  // The conflict comes from the rules even when Claude words the rest.
  const lead = notes.find((n) => n.strong) ?? shown[0];
  const best = options
    .filter((o) => o.id !== "current" && !o.warn && o.stats.rr > base.rr * 1.03)
    .sort((x, y) => y.stats.rr - x.stats.rr)[0];
  const others = options.length - 1;
  const hook = best
    ? `${best.title} gets ${r1(best.stats.rr)}× reward to risk instead of ${r1(base.rr)}×.`
    : others > 0
      ? "Other setups trade some gain for more room or less collateral."
      : null;
  return (
    <section className="coach" aria-label="Trade coach">
      <div className="coach-h">
        <span className="lbl">Coach</span>
        {aiOn && (
          <span className="aichip" tabIndex={0} data-tip="Worded by Claude from the numbers here. Every number is checked.">
            AI
          </span>
        )}
      </div>
      {(lead || hook) && (
        <div className={`coach-lead ${lead?.strong ? "strong" : ""}`}>
          {lead && (
            <p className={`cl-note ${lead.tone}`}>
              <i aria-hidden="true">{lead.tone === "g" ? "▲" : lead.tone === "r" ? "▼" : "•"}</i>
              <span>{lead.text}</span>
            </p>
          )}
          {hook && (
            <p className={`cl-hook ${best ? "better" : ""}`}>
              {best && <Icon n="arrow" />}
              <span>{hook}</span>
            </p>
          )}
        </div>
      )}
      {others > 0 && (
        <details className="coach-more" onToggle={(e) => e.currentTarget.open && setAsked(true)}>
          <summary>
            <span className="cm-t">
              <b>{best ? `Compare ${others + 1} setups` : `See ${others} other setup${others > 1 ? "s" : ""}`}</b>
              <small>Side by side on the same numbers · one tap to use</small>
            </span>
            <span className="cm-chev" aria-hidden="true">
              <Icon n="chev" />
            </span>
          </summary>
          {aiOn && ai.summary && <p className="coach-sum">{ai.summary}</p>}
          <div className="copts">
            {options.map((o) => (
              <OptionCard key={o.id} o={o} base={base} scale={scale} take={(aiOn && ai.takes[o.id]) || o.take} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
