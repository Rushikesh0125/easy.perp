import {
  calc,
  clock,
  combineVerdict,
  IND_NAME,
  isTrade,
  lineNotes,
  onVenue,
  projectIndicator,
  tradeOptions,
  typicalMove,
} from "@easyperp/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { DrawTools, Interp } from "../components/Bits";
import { Chart } from "../components/Chart";
import { Coach } from "../components/Coach";
import { FundingCheck } from "../components/FundingCheck";
import { Icon, Ti } from "../components/Icons";
import { IndCard, IndPicker } from "../components/Indicator";
import { CostTime, RiskMeter, SignalDots } from "../components/Ladder";
import { Tour } from "../components/Tour";
import { PanelRow, type RowId, SizeBox } from "../components/TradePanel";
import { useExplain } from "../lib/explain";
import { useIndicator } from "../lib/indicator";
import { useMarketNotice } from "../lib/status";
import { tradeView } from "../lib/view";
import {
  actions,
  bal,
  HORIZON_LABEL,
  HORIZONS,
  mkt,
  SPAN_CANDLE,
  SPAN_LABEL,
  SPAN_PAST,
  SPANS,
  spanFor,
  startOrder,
  toast,
  tradeInput,
  useApp,
  VENUE,
} from "../store";

/** A target needs this many times the usual move before it counts as a problem to fix. */
const STRETCH = 2;
const r1 = (v: number) => Math.round(v * 10) / 10;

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
  // Paused market or no room for this size: the panel says why, and the confirm button waits.
  const notice = useMarketNotice(m.sym, T?.dir ?? "up", T?.E ?? 0);
  // AI wording for the signals (rule-based until it arrives, or if AI is off).
  const r2 = (v: number) => Math.round(v * 100) / 100;
  // The price the trade was set up at. It only moves when the trade changes or the market drifts more than 1%,
  // so live ticks don't make every AI panel ask Claude again for the same trade.
  const priceAt = useRef<{ sig: string; p: number } | null>(null);
  const sig = ready
    ? JSON.stringify([
        s.mkt,
        s.input,
        s.path,
        s.dir,
        s.horizon,
        s.conf,
        s.size,
        s.entryMode,
        s.exitMode,
        s.lev,
        s.stopPrice,
        s.targets,
      ])
    : "";
  const held = priceAt.current;
  if (ready && (!held || held.sig !== sig || Math.abs(m.price / held.p - 1) > 0.01)) priceAt.current = { sig, p: m.price };
  const payload = ready
    ? {
        sym: s.mkt,
        clientPrice: r2(priceAt.current!.p),
        mode: s.input,
        path: s.input === "draw" ? s.path.map((q) => ({ t: q.t, p: r2(q.p) })) : undefined,
        dir: s.dir,
        horizon: s.horizon,
        conf: s.conf,
        budget: s.budget,
        size: s.size,
        entryMode: s.entryMode,
        exitMode: s.exitMode,
        lev: s.lev,
        balance: Math.round(bal(s)),
        stopPrice: s.stopPrice ? r2(s.stopPrice) : null,
        targets: s.targets.map(r2),
      }
    : null;
  const ai = useExplain(payload);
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
  // What needs fixing first. Any of these opens Setup ideas by itself.
  const stretch = T ? Math.abs(T.target - T.entry) / T.entry / typicalMove(m.vol4h, T.tEnd) : 0;
  const problems = V
    ? [
        V.conflict && `Your ${T!.g > 0 ? "dip" : "bounce"} hits the exit first`,
        T!.exitPastForced && "Exit is past the forced close",
        stretch > STRETCH && `Target needs ${stretch.toFixed(1)}× the usual move`,
      ].filter((x): x is string => !!x)
    : [];
  const baseOpt = options.find((o) => o.id === "current");
  const bestOpt = baseOpt
    ? options
        .filter((o) => o.id !== "current" && !o.warn && o.stats.rr > baseOpt.stats.rr * 1.03)
        .sort((x, y) => y.stats.rr - x.stats.rr)[0]
    : undefined;
  const ideasSum = problems.length
    ? `${problems[0]}${problems.length > 1 ? ` · ${problems.length - 1} more` : V?.conflict ? " · 2 fixes" : ""}`
    : bestOpt && baseOpt
      ? `${bestOpt.title} gets ${r1(bestOpt.stats.rr)}× instead of ${r1(baseOpt.stats.rr)}×`
      : options.length > 1
        ? `Looks solid · ${options.length - 1} other setups to compare`
        : "Looks solid";
  const agree = sigs.filter((g) => g.t === "g").length;
  const anaSum = `${agree} of ${sigs.length} signals agree${verdict && indData ? ` · ${IND_NAME[indData.kind]} ${verdict.stance}` : ""}`;
  const riskPct = Math.max(1, Math.round(((openRisk + (T?.loss ?? 0)) / Math.max(1, bal(s))) * 100));
  // One row open at a time. Until the user picks, Setup ideas opens only when something needs fixing.
  const [row, setRow] = useState<RowId | null | undefined>(undefined);
  const hasProblem = problems.length > 0;
  useEffect(() => setRow(undefined), [hasProblem]);
  const openRow = row === undefined ? (hasProblem ? "ideas" : null) : row;
  const toggleRow = (id: RowId) => setRow(openRow === id ? null : id);
  const peek = (id: RowId) => {
    setRow(id);
    actions.set({ sheetOpen: true });
  };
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
            <span className="qtxt">Quick pick</span>
            <div className="seg" role="group" aria-label="Direction">
              {(["up", "down"] as const).map((d) => (
                <button
                  type="button"
                  key={d}
                  className={s.dir === d ? "on" : ""}
                  aria-pressed={s.dir === d}
                  onClick={() => actions.set({ dir: d })}
                >
                  {d === "up" ? "▲ Up" : "▼ Down"}
                </button>
              ))}
            </div>
            <div className="seg" role="group" aria-label="Over the next">
              {HORIZONS.map((h) => (
                <button
                  type="button"
                  key={h}
                  className={s.horizon === h ? "on" : ""}
                  aria-pressed={s.horizon === h}
                  onClick={() => actions.set({ horizon: h, span: spanFor(h) })}
                >
                  {HORIZON_LABEL[h]}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn sm qconf"
              onClick={() => actions.set({ quick: true })}
              data-tip="Change how sure you are. It scales how much of your max loss is used."
            >
              {s.conf}% sure
            </button>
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
            // Drawing over a quick pick replaces it with the drawn trade.
            can: () => true,
            tool: s.tool,
            get: () => {
              const st = useApp.getState();
              return st.input === "draw" ? st.path : [];
            },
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
                  <button type="button" className="chip" onClick={() => actions.setEntry("dip")} data-tip={V.tipFixDip}>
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
          {s.chartSource === "coingecko" && (
            <a
              className="attrib"
              href="https://www.coingecko.com/en/api?utm_source=easyperp&utm_medium=referral"
              target="_blank"
              rel="noopener noreferrer"
              data-tip="Price history from Solana DEX pools, via the CoinGecko API."
            >
              Data by CoinGecko
            </a>
          )}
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
                onClick={() => actions.setEntry("dip")}
                data-tip={V.tipFixDip}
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
              <span className="pill" tabIndex={0} data-tip={V.tipExpo}>
                {V.dirLabel} · {T!.lev}×
              </span>
              <span className="pv-until">by {clock(T!.tEnd)}</span>
            </>
          ) : (
            <span className="lbl">Your trade</span>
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
            <div className="start-hero">
              <span className="start-pen" aria-hidden="true">
                <Icon n="pen" />
              </span>
              <b>{flat ? "Draw a clearer move" : `Draw where ${m.sym} goes next`}</b>
              <span>Start at the Now line and sketch the path. Your line becomes a trade with a target, an exit and a size.</span>
            </div>
            <button type="button" className="btn sm start-ex" onClick={actions.sample}>
              <Icon n="pen" /> See an example
            </button>
            <div className="start-qp">
              <span className="lbl">Not sure? Just pick a direction</span>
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
                  data-tip={
                    VENUE.carryKind === "borrow"
                      ? `${VENUE.label} charges this every hour a trade is open, on the position size, for longs and shorts.`
                      : `${VENUE.label} settles this every hour: longs pay shorts when it is positive.`
                  }
                >
                  {VENUE.carryLabel} {VENUE.carryKind === "borrow" ? "fee" : "rate"}
                </dt>
                <dd>{(onVenue(VENUE, m).carry * 100).toFixed(4)}%/h</dd>
              </div>
            </dl>
            <FundingCheck
              sym={m.sym}
              venueId={VENUE.id}
              venueLabel={VENUE.label}
              kind={VENUE.carryKind}
              staticPerH={onVenue(VENUE, m).carry}
            />
          </div>
        )}
        {V && T && (
          <div className="pv-body">
            <p className="ps pv-say" tabIndex={0} data-tip={V.tipInterp}>
              <Interp v={V.interp} />
            </p>
            <SizeBox c={T} m={m} V={V} />
            <div className="rowchips" role="group" aria-label="Trade details">
              <button type="button" className={problems.length ? "warn" : ""} onClick={() => peek("ideas")}>
                {problems.length ? `${problems.length} to fix` : "Setup ideas"}
              </button>
              <button type="button" onClick={() => peek("analysis")}>
                {agree} of {sigs.length} agree
              </button>
              <button type="button" onClick={() => peek("risk")}>
                {T.lev}× leverage
              </button>
            </div>
            <div className="prows">
              <PanelRow
                id="ideas"
                open={openRow === "ideas"}
                onToggle={() => toggleRow("ideas")}
                icon="bulb"
                tone={problems.length ? "warn" : ""}
                title="Setup ideas"
                sum={ideasSum}
              >
                {V.conflict && (
                  <div className="pfix">
                    <p>{V.tipConflict}</p>
                    <div className="acts">
                      <button type="button" className="chip" onClick={() => actions.setEntry("dip")} data-tip={V.tipFixDip}>
                        Wait for the dip
                      </button>
                      <button type="button" className="chip" onClick={actions.setExitWide} data-tip={V.tipFixWide}>
                        Wider exit
                      </button>
                    </div>
                  </div>
                )}
                {T.exitPastForced && (
                  <p className="pwarn">
                    <Icon n="warn" size={14} /> The forced close would happen before this exit. Move the exit closer or lower the
                    leverage.
                  </p>
                )}
                <Coach notes={notes} options={options} payload={payload} />
                <div className="pfine">
                  <span className="lbl">Fine-tune</span>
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
                  <div className="pfine-acts">
                    {V.dip && (
                      <>
                        <button
                          type="button"
                          className={`chip ${T.entryMode === "now" ? "on" : ""}`}
                          aria-pressed={T.entryMode === "now"}
                          onClick={() => actions.setEntry("now")}
                          data-tip="Buy now at the market price."
                        >
                          Enter now
                        </button>
                        <button
                          type="button"
                          className={`chip ${T.entryMode === "dip" ? "on" : ""}`}
                          aria-pressed={T.entryMode === "dip"}
                          onClick={() => actions.setEntry("dip")}
                          data-tip={V.tipFixDip}
                        >
                          At the dip
                        </button>
                      </>
                    )}
                    {T.targets.length < 4 && (
                      <button
                        type="button"
                        className="chip"
                        onClick={actions.addTarget}
                        data-tip="Add a target between entry and your last target. The position closes in equal parts at each target."
                      >
                        + Target
                      </button>
                    )}
                    {T.customExit && (
                      <button type="button" className="chip" onClick={actions.resetExit} data-tip="Back to the suggested exit">
                        Reset exit
                      </button>
                    )}
                  </div>
                </div>
              </PanelRow>
              <PanelRow
                id="analysis"
                open={openRow === "analysis"}
                onToggle={() => toggleRow("analysis")}
                icon="ind"
                tone={agree * 2 > sigs.length ? "g" : ""}
                title="Analysis"
                sum={anaSum}
              >
                <SignalDots sigs={sigs} label={sigLbl} ai={{ on: aiOn, summary: ai?.summary }} />
                {inSheet && indCard}
              </PanelRow>
              <PanelRow
                id="risk"
                open={openRow === "risk"}
                onToggle={() => toggleRow("risk")}
                icon="sliders"
                title="Leverage and risk"
                sum={`${T.lev}× · forced close ${V.mapF}${s.user ? ` · ${riskPct}% at risk` : ""}`}
              >
                <div className="step">
                  <span
                    className="lbl"
                    tabIndex={0}
                    data-tip="Higher leverage puts in less money for the same trade, but brings the forced close closer. Win and loss stay the same."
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
                        onClick={() => actions.setLev(l)}
                      >
                        {l}×
                      </button>
                    ))}
                  </div>
                </div>
                <p
                  className="pnote"
                  tabIndex={0}
                  data-tip={`If the price reaches ${V.mapF}, the venue closes the trade and keeps the ${V.collShort} collateral, before your exit can help.`}
                >
                  Forced close at {V.mapF}. Lower leverage moves it further away.
                </p>
                {!!s.user && <RiskMeter open={openRisk} add={T.loss} balance={bal(s)} />}
                <CostTime c={T} V={V} timed={s.timed} />
                <FundingCheck
                  sym={m.sym}
                  venueId={VENUE.id}
                  venueLabel={VENUE.label}
                  kind={VENUE.carryKind}
                  staticPerH={onVenue(VENUE, m).carry}
                  side={T.dir === "up" ? "long" : "short"}
                />
                <button
                  type="button"
                  className="toggle"
                  aria-pressed={s.timed}
                  onClick={() => actions.set({ timed: !s.timed })}
                  data-tip="Off: the trade stays open until a price above is reached or you close it. On: it also closes when your line ends."
                >
                  <span className="sw2" />
                  <span>Close when my line ends</span>
                </button>
              </PanelRow>
            </div>
          </div>
        )}
        {V && T && (
          <div className="pv-foot">
            {!V.belowMin && (
              <p className="cta-cost">
                <b>{V.collShort}</b> in + about <b>{V.costs}</b> in fees and borrow
              </p>
            )}
            <button
              type="button"
              className="btn pri"
              onClick={startOrder}
              disabled={!!s.user && (V.belowMin || notice?.tone === "stop")}
            >
              {s.venueMode === "live" ? V.cta.replace("demo trade", "live trade") : V.cta}
            </button>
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
