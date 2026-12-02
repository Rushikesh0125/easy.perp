import { calc, isTrade, money, px, SCENARIOS, sgn, type Trade } from "@easyperp/core";
import { DrawTools, Metrics } from "../components/Bits";
import { Chart } from "../components/Chart";
import { Icon, Ti } from "../components/Icons";
import { actions, pracInput, practice, scn, useApp, VENUE } from "../store";

export function Practice({ phone }: { phone: boolean }) {
  const s = useApp();
  const pr = s.prac;
  const sc = scn(s);
  const inp = pracInput(s);
  const c = calc(inp);
  const ready = isTrade(c);
  const showAct = pr.phase === "reveal" || pr.phase === "done";
  const marks =
    pr.phase === "done" && pr.result?.o.exitT != null
      ? [{ t: pr.result.o.exitT, p: pr.result.o.exitP!, kind: pr.result.o.reason === "exit" ? ("x" as const) : ("o" as const) }]
      : null;
  const tools = (
    <DrawTools
      tool={s.tool}
      canUndo={pr.undo.length > 0}
      canClear={pr.path.length > 0}
      onTool={(tool) => actions.set({ tool })}
      onUndo={practice.undo}
      onClear={practice.clear}
    />
  );
  return (
    <div className="prac">
      <section className="panel cpanel" aria-label="Practice chart">
        <div className="chead">
          <div>
            <div className="lbl">Practice · real history · {sc.date}</div>
            <div className="price" style={{ fontSize: 26 }}>
              {sc.sym} · {sc.title}
            </div>
          </div>
          {pr.phase === "draw" && <div className="tools">{tools}</div>}
        </div>
        <Chart
          id="ch-prac"
          className="chartbox drawable"
          label="Practice chart. The future is hidden until you reveal it."
          opts={{
            m: sc,
            hist: sc.hist,
            tMin: phone ? -5 : -10,
            path: pr.path,
            c: ready ? c : null,
            levels: ready,
            mode: "draw",
            invite: pr.phase === "draw",
            handle: pr.phase === "draw",
            fog: showAct ? pr.reveal : 0,
            actual: showAct ? sc.actual.filter((q) => q.t <= pr.reveal) : null,
            marks,
            room: 0.06,
            base: sc.base,
          }}
          draw={{
            can: () => useApp.getState().prac.phase === "draw",
            tool: s.tool,
            get: () => useApp.getState().prac.path,
            before: practice.pushUndo,
            set: practice.commit,
          }}
        />
        {pr.phase === "draw" && (
          <div className="mtools" style={{ borderTop: 0, padding: 8 }}>
            {tools}
          </div>
        )}
      </section>
      <aside className="panel" style={{ display: "flex", flexDirection: "column", overflow: "auto" }}>
        <div className="pv-body">
          <div className="scn">
            {SCENARIOS.map((x, i) => (
              <button type="button" key={x.id} className={`chip ${i === pr.i ? "on" : ""}`} onClick={() => practice.scenario(i)}>
                {x.sym} · {x.date.split(",")[0]}
              </button>
            ))}
          </div>
          <div className="score">
            <div>
              <small className="lbl">Streak</small>
              <b>{pr.streak}</b>
            </div>
            <div>
              <small className="lbl">Best</small>
              <b>{pr.best}</b>
            </div>
            <div>
              <small className="lbl">Played</small>
              <b>{pr.played}</b>
            </div>
          </div>
          {!ready ? (
            <div className="empty" style={{ padding: "8px 0" }}>
              <span className="pen" aria-hidden="true">
                <Icon n="pen" />
              </span>
              <div className="big">Draw your call</div>
              <p className="muted" style={{ margin: 0 }}>
                The future is hidden. Draw, review the trade, then reveal what happened.
              </p>
            </div>
          ) : pr.phase === "draw" ? (
            <>
              <PracMetrics c={c} />
              {c.dip && <Fixes c={c} />}
              <button type="button" className="btn pri" onClick={practice.reveal}>
                <Icon n="eye" /> Reveal what happened
              </button>
            </>
          ) : pr.phase === "reveal" ? (
            <>
              <PracMetrics c={c} />
              <button type="button" className="btn pri" disabled>
                Revealing…
              </button>
            </>
          ) : (
            pr.result && <Result />
          )}
          <p className="fine" style={{ textAlign: "left" }}>
            Play money. Scores stay in practice and never touch your balance.
          </p>
        </div>
      </aside>
    </div>
  );
}

function PracMetrics({ c }: { c: Trade }) {
  return (
    <Metrics
      big
      commit={money(c.coll, 0)}
      gain={sgn(c.net, 0)}
      loss={`−${money(c.loss, 0)}`}
      labels={["Commit", "At target", "At exit"]}
      tips={{ commit: "Play-money collateral for this replay." }}
    />
  );
}

function Fixes({ c }: { c: Trade }) {
  const inp = pracInput();
  const up = c.g > 0,
    dp = scn().dp;
  const cd = calc(inp, { entryMode: "dip" }),
    cw = calc(inp, { entryMode: "now", exitMode: "wide" }),
    ck = calc(inp, { entryMode: "now", exitMode: "tight" });
  if (!isTrade(cd) || !isTrade(cw) || !isTrade(ck)) return null;
  const keep = c.entryMode === "now" && c.exitMode === "tight";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {c.conflict && (
        <span
          className="cflag"
          tabIndex={0}
          data-tip={`Your trade could close during the ${up ? "dip" : "bounce"} you drew, before the move you expect.`}
        >
          <Icon n="warn" /> Exit inside your dip
          <Ti />
        </span>
      )}
      <div className="opts">
        <button
          type="button"
          className={`opt ${c.entryMode === "dip" ? "on" : ""}`}
          onClick={() => practice.setVariant("dip")}
          data-tip={`Limit entry at $${px(cd.entry, dp)}. Nothing opens if the price never gets there.`}
        >
          <span>Wait for dip</span>
          <b>{money(cd.E, 0)}</b>
        </button>
        <button
          type="button"
          className={`opt ${c.exitMode === "wide" ? "on" : ""}`}
          onClick={() => practice.setVariant("wide")}
          data-tip={`Exit at $${px(cw.stop, dp)} with a smaller position.`}
        >
          <span>Wider exit</span>
          <b>{money(cw.E, 0)}</b>
        </button>
        <button
          type="button"
          className={`opt ${keep ? "on" : ""}`}
          onClick={() => practice.setVariant("keep")}
          data-tip="Keep the tight exit as drawn."
        >
          <span>As drawn</span>
          <b>{money(ck.E, 0)}</b>
        </button>
      </div>
    </div>
  );
}

function Result() {
  const pr = useApp((s) => s.prac);
  const s = scn();
  const { o, dirRight, targetHit } = pr.result!;
  const msg =
    o.reason === "exit"
      ? dirRight
        ? "Your call was right, but the exit closed the trade first."
        : "The planned exit limited the loss."
      : o.reason === "target"
        ? "Target reached. The trade closed in profit."
        : o.reason === "nofill"
          ? "The price never reached your entry, so nothing opened."
          : "Time ran out before either price was reached.";
  const v = (k: "dip" | "wide" | "keep") =>
    k === "dip"
      ? pr.entryMode === "dip"
      : k === "wide"
        ? pr.exitMode === "wide" && pr.entryMode === "now"
        : pr.entryMode === "now" && pr.exitMode === "tight";
  return (
    <>
      <Metrics
        labels={["Direction", "Target", "Trade"]}
        commit={dirRight ? "✓ Right" : "✕ Wrong"}
        gain={targetHit ? "✓ Hit" : "✕ Missed"}
        loss={o.reason === "nofill" ? "No fill" : sgn(o.net, 0)}
        cls={[dirRight ? "g" : "l", targetHit ? "g" : "l", o.net >= 0 ? "g" : "l"]}
      />
      <p style={{ margin: 0, fontWeight: 600 }}>{msg}</p>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        {s.lesson}
      </p>
      <div className="lbl">Change one decision and replay</div>
      <div className="opts">
        {(
          [
            ["dip", "Wait for dip"],
            ["wide", "Wider exit"],
            ["keep", "As drawn"],
          ] as const
        ).map(([k, n]) => (
          <button type="button" key={k} className={`opt ${v(k) ? "on" : ""}`} onClick={() => practice.replay(k)}>
            <span>{n}</span>
            <b>Replay</b>
          </button>
        ))}
      </div>
      <div className="row">
        <button type="button" className="btn" onClick={practice.redraw}>
          <Icon n="pen" /> Redraw
        </button>
        <button type="button" className="btn" onClick={practice.next}>
          Next scenario <Icon n="arrow" />
        </button>
      </div>
      <p className="fine" style={{ textAlign: "left", margin: 0 }}>
        Costs use {VENUE.label} fees and hourly {VENUE.carryLabel.toLowerCase()}.
      </p>
    </>
  );
}
