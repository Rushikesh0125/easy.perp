/* Trade coach panel: what the drawn line asks of the market, then the same trade set up other ways,
   compared on the same numbers. "Use this" applies one change; undo brings the previous setup back. */
import { type LineNote, money, TAG_LABEL, type TradeOption } from "@easyperp/core";
import type { CoachText } from "../lib/coach";
import { actions } from "../store";
import { Icon } from "./Icons";

const r1 = (v: number) => Math.round(v * 10) / 10;

export function Coach({ notes, options, ai }: { notes: LineNote[]; options: TradeOption[]; ai: CoachText | null }) {
  const aiOn = ai?.source === "ai";
  const shown = aiOn && ai.notes.length >= 2 ? ai.notes : notes;
  if (!options.length) return null;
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
      {shown.length > 0 && (
        <ul className="lnotes" aria-label="About your line">
          {shown.map((n) => (
            <li key={n.text} className={`lnote ${n.tone}`}>
              <i aria-hidden="true">{n.tone === "g" ? "▲" : n.tone === "r" ? "▼" : "•"}</i>
              <span>{n.text}</span>
            </li>
          ))}
        </ul>
      )}
      {options.length > 1 && (
        <>
          <div className="coach-sub">
            <span className="lbl">Same idea, other setups</span>
          </div>
          {aiOn && ai.summary && <p className="coach-sum">{ai.summary}</p>}
          <div className="copts">
            {options.map((o) => {
              const cur = o.id === "current";
              const take = (aiOn && ai.takes[o.id]) || o.take;
              return (
                <article key={o.id} className={`copt ${cur ? "on" : ""}`}>
                  <div className="copt-h">
                    <b>{o.title}</b>
                    {o.tags.map((t) => (
                      <span key={t} className="ctag">
                        {TAG_LABEL[t]}
                      </span>
                    ))}
                  </div>
                  <dl className="copt-n">
                    <div>
                      <dt>Gain</dt>
                      <dd className="g">{money(o.stats.gain, 0)}</dd>
                    </div>
                    <div>
                      <dt>Loss</dt>
                      <dd className="l">{money(o.stats.loss, 0)}</dd>
                    </div>
                    <div>
                      <dt>Reward/risk</dt>
                      <dd>{r1(o.stats.rr)}×</dd>
                    </div>
                    <div>
                      <dt>Collateral</dt>
                      <dd>{money(o.stats.coll, 0)}</dd>
                    </div>
                  </dl>
                  <p className="copt-t">{take}</p>
                  {o.warn && (
                    <span className="cflag">
                      <Icon n="warn" /> {o.warn}
                    </span>
                  )}
                  {cur ? (
                    <span className="copt-cur">Current</span>
                  ) : (
                    <button type="button" className="btn sm" onClick={() => actions.applyOption(o.patch, o.title)}>
                      Use this
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
