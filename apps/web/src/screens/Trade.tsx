import { calc, combineVerdict, IND_NAME, isTrade, lineNotes, projectIndicator, tradeOptions } from "@easyperp/core";
import { useMemo } from "react";
import { DrawTools, Interp } from "../components/Bits";
import { Chart } from "../components/Chart";
import { Coach } from "../components/Coach";
import { Icon, Ti } from "../components/Icons";
import { IndCard, IndPicker } from "../components/Indicator";
import { CostTime, Ladder, RatioBar, ReadRecord, RiskMeter, SignalDots } from "../components/Ladder";
import { Tour } from "../components/Tour";
import { useCoach } from "../lib/coach";
import { crowd } from "../lib/crowd";
import { useExplain } from "../lib/explain";
import { useIndicator } from "../lib/indicator";
import { tradeView } from "../lib/view";
import {
  actions,
  bal,
  mkt,
  SPAN_CANDLE,
  SPAN_LABEL,
  SPAN_PAST,
  SPANS,
  startOrder,
  toast,
  tradeInput,
  useApp,
  VENUE,
} from "../store";

const NO_DIP_TIP =
  "Live trades enter at the current price. Jupiter can't hold an order until the price dips, so use a wider exit instead.";

/** Price in the viewer's number format (separators follow their locale; always USD). */
const fmts = new Map<number, Intl.NumberFormat>();
function usdFmt(dp: number) {
  let f = fmts.get(dp);
  if (!f) {
    f = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: "USD",
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: dp,
      maximumFractionDigits: dp,
    });
    fmts.set(dp, f);
  }
  return f;
}

export function Trade({ phone }: { phone: boolean }) {
  const s = useApp();
  const m = mkt(s);
  const inp = tradeInput(s);
  const c = calc(inp);
  const ready = isTrade(c);
  const T = ready ? c : null;
  const flat = !!c && !ready;
  const V = ready ? tradeView(c, m, inp, !!s.user) : null;
  // AI wording for the signals (rule-based until it arrives, or if AI is off).
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const payload = ready
    ? {
        sym: s.mkt,
        clientPrice: r2(m.price),
        mode: s.input,
        path: s.input === "draw" ? s.path.map((q) => ({ t: q.t, p: r2(q.p) })) : undefined,
        dir: s.dir,
        horizon: s.horizon,
        conf: s.conf,
        budget: s.budget,
        entryMode: s.entryMode,
        exitMode: s.exitMode,
        lev: s.lev,
        balance: Math.round(bal(s)),
        stopPrice: s.stopPrice ? r2(s.stopPrice) : null,
        targets: s.targets.map(r2),
      }
    : null;
  const ai = useExplain(payload);
  // Coach: alternatives and line notes from core math (instant), wording from Claude when it arrives.
  const coachAi = useCoach(payload);
  const options = ready ? tradeOptions(inp) : [];
  const notes = T ? lineNotes(T, m) : [];
  const aiOn = ai?.source === "ai";
  // Indicator applied for this candle size, with its verdict on the drawn trade.
  const indSt = useIndicator({ sym: s.mkt, span: s.span, ind: s.ind }, payload);
  const indData = s.ind ? indSt.data : null;
  // The indicator run along the drawn line, recomputed locally as the line changes.
  const line = s.input === "draw" ? s.path : ready ? c.path : [];
  const proj = useMemo(
    () =>
      indData?.base && line.length > 1
        ? projectIndicator(indData.kind, indData.base.c, indData.base.t, indData.candleH, line, Date.now() / 1000, indData.dp)
        : null,
    [indData, line],
  );
  // The setup verdict from the API, adjusted by what the indicator says about the line itself.
  const verdict =
    indData?.verdict && proj ? combineVerdict(indData.kind, indData.verdict, proj.checks) : (indData?.verdict ?? null);
  const ind = indData ? { ...indData, proj, verdict } : null;
  const indSig =
    ind?.verdict && ind.verdict.stance !== "mixed"
      ? [
          {
            t: ind.verdict.stance === "agrees" ? ("g" as const) : ("r" as const),
            l: ind.verdict.strength,
            h: ind.verdict.label,
            tip: ind.verdict.line,
          },
        ]
      : [];
  const sigs = [...(aiOn ? ai.signals : (V?.sigs ?? [])), ...indSig];
  const sigLbl = aiOn ? ai.balance.label : V?.sigLbl;
  const pvStyle = V ? (aiOn ? { ...V.css, ["--sg" as string]: `${ai.balance.share * 100}%` } : V.css) : undefined;
  const draw = s.input === "draw";
  // What the open trades lose if every planned exit triggers (shown next to this trade's own loss).
  const openRisk = s.positions
    .filter((q) => q.state === "open")
    .reduce((a, q) => a + (q.E * Math.abs(q.entryPrice - q.stop)) / q.entryPrice, 0);
  const sizeMax = Math.max(VENUE.minCollateral, Math.floor(bal(s)), Math.ceil(T?.coll ?? 0));
  const tools = (
    <DrawTools
      tool={s.tool}
      canUndo={s.undo.length > 0}
      canClear={s.path.length > 0}
      onTool={(tool) => actions.set({ tool })}
      onUndo={actions.undo}
      onClear={actions.clear}
    />
  );
  const sheetOpen = s.sheetOpen && phone && ready;
  // Phones with a trade: the reading goes in the trade sheet, next to the trade it judges (no room under the chart).
  const inSheet = phone && !!V;
  const indCard = s.ind ? (
    <IndCard st={indSt} proj={proj} verdict={verdict} compact={phone && !inSheet} onClose={() => actions.setInd(null)} />
  ) : null;

  return (
    <div className="trade">
      <h1 className="sr-only">Trade {m.sym}</h1>
      <section className="panel cpanel" aria-label="Chart">
        <div className="chead">
          <button
            type="button"
            className="mkt"
            onClick={() => actions.set({ menu: "mkt" })}
            aria-haspopup="menu"
            aria-expanded={s.menu === "mkt"}
            aria-label={`Change market, ${m.name}`}
          >
            {m.sym}
            <Icon n="chev" />
          </button>
          <div className="pricebox">
            <div className="price">{usdFmt(m.dp).format(m.price)}</div>
            <span className={`chg ${m.chg >= 0 ? "g" : "l"}`}>
              {m.chg >= 0 ? "▲" : "▼"} {Math.abs(m.chg)}% <small>24h</small>
            </span>
          </div>
          <div className="cctl">
            <div className="seg spans" role="group" aria-label="Candle size">
              {SPANS.map((sp) => (
                <button
                  type="button"
                  key={sp}
                  className={s.span === sp ? "on" : ""}
                  aria-pressed={s.span === sp}
                  onClick={() => actions.setSpan(sp)}
                >
                  {SPAN_LABEL[sp]}
                </button>
              ))}
            </div>
            <div className="seg cstyle" role="group" aria-label="Chart type">
              {(["line", "candle"] as const).map((k) => (
                <button
                  type="button"
                  key={k}
                  className={s.chartStyle === k ? "on" : ""}
                  aria-pressed={s.chartStyle === k}
                  aria-label={k === "line" ? "Line chart" : "Candlestick chart"}
                  data-tip={k === "line" ? "Switch to a line chart" : "Switch to candles"}
                  onClick={() => actions.setChartStyle(k)}
                >
                  <Icon n={k === "line" ? "trade" : "candles"} />
                </button>
              ))}
            </div>
            <IndPicker value={s.ind} onChange={actions.setInd} />
          </div>
          {draw && <div className="tools">{tools}</div>}
        </div>
        {!draw && (
          <div className="quickbar">
            <Icon n="trade" />
            <span className="qtxt">Quick pick is on. Drawing gives you a more precise trade.</span>
            <button type="button" className="btn sm on" onClick={() => actions.set({ input: "draw", tool: "draw" })}>
              <Icon n="pen" /> Draw instead
            </button>
          </div>
        )}
        <Chart
          id="ch-trade"
          className="chartbox drawable"
          label="Price chart. Draw your trade to the right of Now."
          opts={{
            m,
            hist: m.hist,
            style: s.chartStyle,
            candleH: SPAN_CANDLE[s.span],
            tMin: -SPAN_PAST[s.span] / (phone ? 2.4 : 1),
            tMax: s.span,
            // Price room scales with time: a 15m view zooms in, a 1d view zooms out.
            room: Math.max(0.008, 0.03 * Math.sqrt(s.span / 4)),
            path: draw ? s.path : ready ? c.path : [],
            c: ready ? c : null,
            levels: ready,
            mode: s.input,
            invite: draw,
            handle: draw,
            dragLevels: true,
            ind,
          }}
          draw={{
            can: () => useApp.getState().input === "draw",
            tool: s.tool,
            get: () => useApp.getState().path,
            before: actions.pushUndo,
            set: actions.commitPath,
            level: { before: actions.pushUndo, set: actions.setLevel },
          }}
          callout={
            !phone && V?.conflict ? (
              <>
                <b tabIndex={0} data-tip={V.tipConflict}>
                  <Icon n="warn" size={14} /> Exit inside your dip
                  <Ti />
                </b>
                <div className="acts">
                  <button
                    type="button"
                    className="chip"
                    disabled={s.venueMode === "live"}
                    onClick={() => actions.setEntry("dip")}
                    data-tip={s.venueMode === "live" ? NO_DIP_TIP : V.tipFixDip}
                  >
                    Wait for dip
                  </button>
                  <button type="button" className="chip" onClick={actions.setExitWide} data-tip={V.tipFixWide}>
                    Wider exit
                  </button>
                </div>
              </>
            ) : null
          }
        />
        <div className="cfoot">
          {V && (
            <p className="ps" tabIndex={0} data-tip={V.tipInterp}>
              <Interp v={V.interp} />
            </p>
          )}
          {V?.dip && (
            <div className="q">
              <span className="lbl">Enter</span>
              <button
                type="button"
                className={`chip ${T!.entryMode === "now" ? "on" : ""}`}
                aria-pressed={T!.entryMode === "now"}
                onClick={() => actions.setEntry("now")}
                data-tip="Buy now at the market price."
              >
                Now
              </button>
              <button
                type="button"
                className={`chip ${T!.entryMode === "dip" ? "on" : ""}`}
                aria-pressed={T!.entryMode === "dip"}
                disabled={s.venueMode === "live"}
                onClick={() => actions.setEntry("dip")}
                data-tip={s.venueMode === "live" ? NO_DIP_TIP : V.tipFixDip}
              >
                At the dip
              </button>
            </div>
          )}
        </div>
        {!inSheet && indCard}
      </section>
      {draw && <div className="mtools">{tools}</div>}
      <aside className={`panel rail ${sheetOpen ? "open" : ""}`} id="pv" aria-label="Trade preview" style={pvStyle}>
        {ready && (
          <button
            type="button"
            className="grab"
            onClick={() => actions.set({ sheetOpen: !s.sheetOpen })}
            aria-label={`${s.sheetOpen ? "Collapse" : "Expand"} trade preview`}
          >
            <i />
          </button>
        )}
        <div className="pv-h">
          {V ? (
            <>
              <span className="pill">{V.dirLabel}</span>
              <span className="chipi" tabIndex={0} data-tip={V.tipExpo}>
                <span>{V.levBadge}</span>
                <Ti />
              </span>
            </>
          ) : (
            <span className="lbl">Your trade</span>
          )}
          {V && (
            <button
              type="button"
              className="ibtn i36 pv-crowd"
              onClick={crowd.post}
              aria-label="Post to Crowd"
              data-tip="Share this drawing in Crowd so others can take it. Only the shape is shared, not your size."
            >
              <Icon n="crowd" />
            </button>
          )}
          {phone && (
            <button
              type="button"
              className="ibtn x ml-auto i36"
              onClick={() => actions.set({ sheetOpen: !s.sheetOpen })}
              aria-label="Collapse"
            >
              <Icon n="chev" />
            </button>
          )}
        </div>
        {!V && phone && (
          <div className="empty">
            <button
              type="button"
              className="pen"
              aria-label="Start drawing"
              onClick={() => {
                actions.set({ tool: "draw", input: "draw" });
                toast("Drag from the Now line into the shaded area");
              }}
            >
              <Icon n="pen" />
            </button>
            <div>
              <div className="big">{flat ? "Draw a clearer move" : `Draw where ${m.sym} goes next`}</div>
              <button type="button" className="link qp fs-xs mh28" onClick={() => actions.set({ quick: true })}>
                Not sure? Quick pick ↑ / ↓
              </button>
              {draw && (
                <button type="button" className="link fs-xs mh28 ex-link" onClick={actions.sample}>
                  See an example
                </button>
              )}
            </div>
          </div>
        )}
        {!V && !phone && (
          <div className="start">
            <ol className="start-steps">
              <li>
                <b>Draw</b>
                <span>From the Now line, sketch where {m.sym} goes and by when.</span>
              </li>
              <li>
                <b>Review</b>
                <span>Your line becomes a trade: what you put in, your target and your exit.</span>
              </li>
              <li>
                <b>Open</b>
                <span>Open it as is, or adjust the size and exit first.</span>
              </li>
            </ol>
            <button type="button" className="btn sm start-ex" onClick={actions.sample}>
              <Icon n="pen" /> See an example
            </button>
            <div className="start-qp">
              <span className="lbl">Not sure? Quick pick</span>
              <div className="start-qp-b">
                {(["up", "down"] as const).map((d) => (
                  <button type="button" key={d} className={`qpb ${d}`} onClick={() => actions.set({ dir: d, quick: true })}>
                    <span aria-hidden="true">{d === "up" ? "▲" : "▼"}</span> {d === "up" ? "Goes up" : "Goes down"}
                  </button>
                ))}
              </div>
            </div>
            <dl className="start-mkt" aria-label={`${m.sym} right now`}>
              <div>
                <dt>24h change</dt>
                <dd className={m.chg >= 0 ? "g" : "l"}>
                  {m.chg >= 0 ? "+" : "−"}
                  {Math.abs(m.chg)}%
                </dd>
              </div>
              <div>
                <dt
                  tabIndex={0}
                  data-tip="How far the price usually moves in 4 hours, up or down. A target well past this needs an unusual move."
                >
                  Usual 4h move
                </dt>
                <dd>±{(m.vol4h * 100).toFixed(1)}%</dd>
              </div>
              <div>
                <dt
                  tabIndex={0}
                  data-tip="Jupiter charges this every hour a trade is open, on the position size, for longs and shorts."
                >
                  Borrow fee
                </dt>
                <dd>{(m.carry * 100).toFixed(4)}%/h</dd>
              </div>
            </dl>
          </div>
        )}
        {V && (
          <div className="pv-body">
            <div className="mflag rail-h">
              <p className="ps fs-17">
                <Interp v={V.interp} />
              </p>
              {inSheet && verdict && !s.sheetOpen && (
                <button
                  type="button"
                  className={`ind-vchip ind-peek ${verdict.stance}`}
                  onClick={() => actions.set({ sheetOpen: true })}
                  aria-label={`${indData?.label ?? "Indicator"}: ${verdict.stance}. Open the reading`}
                >
                  <Icon n={verdict.stance === "agrees" ? "check" : verdict.stance === "disagrees" ? "x" : "warn"} size={14} />
                  <span>
                    {IND_NAME[indData!.kind]}: <b>{verdict.stance}</b>
                  </span>
                </button>
              )}
              {V.conflict && (
                <span className="cflag" tabIndex={0} data-tip={V.tipConflict}>
                  <Icon n="warn" /> Exit in dip
                </span>
              )}
            </div>
            <ReadRecord
              reads={s.reads}
              days={s.days}
              sym={m.sym}
              open={s.venueMode === "live" ? s.liveOpen : s.positions.filter((q) => q.state === "open").length}
            />
            <Ladder c={T!} m={m} V={V} draw={draw} live={s.venueMode === "live"} phone={phone} />
            <div className="more">
              <RatioBar c={T!} V={V} />
              <SignalDots sigs={sigs} label={sigLbl} ai={{ on: aiOn, summary: ai?.summary }} />
              {inSheet && indCard}
              <Coach notes={notes} options={options} ai={coachAi} />
              <CostTime c={T!} V={V} timed={s.timed} />
              <details className="adj">
                <summary>Adjust</summary>
                <div className="adjgrid">
                  <Stepper
                    label="Target"
                    value={V.target}
                    onDown={() => actions.nudgeTarget(-1)}
                    onUp={() => actions.nudgeTarget(1)}
                    down="Lower target"
                    up="Raise target"
                  />
                  <Stepper
                    label="Time"
                    value={V.timeS}
                    onDown={() => actions.nudgeTime(-1)}
                    onUp={() => actions.nudgeTime(1)}
                    down="Sooner"
                    up="Later"
                  />
                  <Stepper
                    label="Risk budget"
                    tip="The most you plan to lose if your exit triggers, fees included."
                    value={s.size ? "Set by trade size" : `$${s.budget}`}
                    onDown={() => actions.nudgeBudget(-1)}
                    onUp={() => actions.nudgeBudget(1)}
                    down="Lower budget"
                    up="Raise budget"
                  />
                  <div className="step">
                    <span
                      className="lbl"
                      tabIndex={0}
                      data-tip="More collateral moves the forced-close price further away. Gain and loss for the same price move stay the same."
                    >
                      Leverage
                      <Ti />
                    </span>
                    <div className="seg" role="group" aria-label="Leverage">
                      {[3, 5, 10].map((l) => (
                        <button
                          type="button"
                          key={l}
                          className={s.lev === l ? "on" : ""}
                          aria-pressed={s.lev === l}
                          onClick={() => actions.set({ lev: l })}
                        >
                          {l}×
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="toggle"
                    aria-pressed={s.timed}
                    onClick={() => actions.set({ timed: !s.timed })}
                    data-tip="Off: the trade stays open until a price above is reached or you close it. On: it also closes when your line ends."
                  >
                    <span className="sw2" />
                    <span>Close when the line ends</span>
                  </button>
                </div>
              </details>
            </div>
          </div>
        )}
        {V && (
          <div className="pv-foot">
            <div className="szrow">
              <div className="szv">
                <span
                  className="lbl"
                  tabIndex={0}
                  data-tip={
                    s.size
                      ? `The collateral you put in, at ${s.lev}×. If your exit triggers you lose about ${V.lossShort.slice(1)}. Change the risk budget to size from risk again.`
                      : `The collateral you put in. It's sized so your exit loses about your $${s.budget} risk budget${T!.cap === "bal" ? ", limited by your balance" : ""}. Drag or use − / + to pick an amount instead.`
                  }
                >
                  Trade size
                  <Ti />
                </span>
                <b>{V.collShort}</b>
                <small>lose {V.lossShort.slice(1)} at exit</small>
              </div>
              <button type="button" className="szb" onClick={() => actions.nudgeSize(-1)} aria-label="Smaller trade">
                −
              </button>
              <input
                type="range"
                className="szr"
                min={VENUE.minCollateral}
                max={sizeMax}
                step={1}
                value={Math.round(T!.coll)}
                onChange={(e) => actions.setSize(+e.target.value)}
                aria-label="Trade size"
                aria-valuetext={`${V.collShort}, lose ${V.lossShort.slice(1)} at exit`}
                style={{
                  ["--p" as string]: `${((T!.coll - VENUE.minCollateral) / Math.max(1, sizeMax - VENUE.minCollateral)) * 100}%`,
                }}
              />
              <button type="button" className="szb" onClick={() => actions.nudgeSize(1)} aria-label="Bigger trade">
                +
              </button>
            </div>
            {s.size != null && (
              <button type="button" className="link fs-xs szreset" onClick={() => actions.nudgeBudget(0)}>
                Size from my ${s.budget} risk budget instead
              </button>
            )}
            {!!s.user && <RiskMeter open={openRisk} add={T!.loss} balance={bal(s)} />}
            {!!s.user && !V.belowMin && (
              <p className="cta-cost">
                <b>{V.collShort}</b> collateral + about <b>{V.costs}</b> in fees and borrow
              </p>
            )}
            <button type="button" className="btn pri" onClick={startOrder} disabled={!!s.user && V.belowMin}>
              {s.venueMode === "live" ? V.cta.replace("demo trade", "live trade") : V.cta}
            </button>
            <label className="toggle remind">
              <input type="checkbox" checked={s.remind} onChange={(e) => actions.setRemind(e.target.checked)} />
              <span className="sw2" aria-hidden="true" />
              <span>Tell me when it closes, to see if my read was right</span>
            </label>
          </div>
        )}
      </aside>
      <Tour active={!s.menu && !s.quick && s.onb == null && !s.sheetOpen} drawn={!!V} />
    </div>
  );
}

function Stepper(p: {
  label: string;
  tip?: string;
  value: string;
  onDown: () => void;
  onUp: () => void;
  down: string;
  up: string;
}) {
  return (
    <div className="step">
      <span className="lbl" tabIndex={p.tip ? 0 : undefined} data-tip={p.tip}>
        {p.label}
        {p.tip && <Ti />}
      </span>
      <button type="button" onClick={p.onDown} aria-label={p.down}>
        −
      </button>
      <b>{p.value}</b>
      <button type="button" onClick={p.onUp} aria-label={p.up}>
        +
      </button>
    </div>
  );
}
