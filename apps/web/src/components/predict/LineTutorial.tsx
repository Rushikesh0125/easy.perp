/* How draw-the-line works, in five pictures: draw, lock in, watch it play out, closer than the middle wins, then a
   practice round against four example players. Opens by itself the first time someone opens Draw the line, and from
   the "How it works" button after that. */
import { type LineShape, medianOf, scoreLine } from "@easyperp/core";
import { useRef, useState } from "react";
import { Modal } from "../../Overlays";

const KEY = "ep.lineTutorial";
export const tutorialSeen = () => {
  try {
    return localStorage.getItem(KEY) === "done";
  } catch {
    return true;
  }
};
const markSeen = () => {
  try {
    localStorage.setItem(KEY, "done");
  } catch {
    /* private mode: it just shows again next time */
  }
};

/* ---------- a small made-up market to show and practise on ---------- */

const W = 480;
const H = 220;
const LEN = 60;
const RANGE = 0.012;
const HX0 = 16;
const HX1 = 176;
const FX0 = 196;
const FX1 = 464;
const y = (r: number) => H / 2 - ((r - 1) / RANGE) * (H / 2 - 18);
const fx = (t: number) => FX0 + (t / LEN) * (FX1 - FX0);
const d = (s: LineShape) => s.map((q, i) => `${i ? "L" : "M"}${fx(q.t).toFixed(1)},${y(q.r).toFixed(1)}`).join(" ");

/** The real path in the example: a dip, then a climb. */
const REAL: LineShape = Array.from({ length: 31 }, (_, i) => {
  const t = i * 2;
  return { t, r: 1 - 0.0045 * Math.sin((t / 60) * Math.PI) + 0.0001 * t + 0.0011 * Math.sin(t * 0.9) };
});
/** Four example players. */
const BOTS: { who: string; shape: LineShape }[] = [
  {
    who: "AK",
    shape: [
      { t: 0, r: 1 },
      { t: 25, r: 0.9965 },
      { t: 60, r: 1.005 },
    ],
  },
  {
    who: "MJ",
    shape: [
      { t: 0, r: 1 },
      { t: 30, r: 1.004 },
      { t: 60, r: 1.008 },
    ],
  },
  {
    who: "RS",
    shape: [
      { t: 0, r: 1 },
      { t: 30, r: 0.998 },
      { t: 60, r: 1.003 },
    ],
  },
  {
    who: "LT",
    shape: [
      { t: 0, r: 1 },
      { t: 20, r: 0.995 },
      { t: 60, r: 0.99 },
    ],
  },
];
/** Example history before the start: 20 candles, [open, close, high, low] as ratios to the start. */
const HIST = Array.from({ length: 20 }, (_, i) => {
  const c = 1 - 0.006 + i * 0.0003 + 0.0018 * Math.sin(i * 1.3);
  const o = i ? 1 - 0.006 + (i - 1) * 0.0003 + 0.0018 * Math.sin((i - 1) * 1.3) : c - 0.001;
  const end = i === 19 ? 1 : c;
  return { o, c: end, h: Math.max(o, end) + 0.0008, l: Math.min(o, end) - 0.0008 };
});

function HistCandles() {
  const bw = ((HX1 - HX0) / HIST.length) * 0.6;
  return (
    <g className="pd-candles">
      {HIST.map((k, i) => {
        const x = HX0 + ((i + 0.5) / HIST.length) * (HX1 - HX0);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed example data
          <g key={i} className={k.c >= k.o ? "up" : "dn"}>
            <line x1={x} x2={x} y1={y(k.h)} y2={y(k.l)} />
            <rect x={x - bw / 2} y={y(Math.max(k.o, k.c))} width={bw} height={Math.max(1.5, Math.abs(y(k.o) - y(k.c)))} />
          </g>
        );
      })}
    </g>
  );
}

function Base({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <svg className="tut-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <rect className="tut-future" x={FX0} y={8} width={FX1 - FX0} height={H - 16} rx={12} />
      <line className="tut-zero" x1={HX0} x2={FX1} y1={y(1)} y2={y(1)} />
      <HistCandles />
      <line className="tut-now" x1={FX0} x2={FX0} y1={8} y2={H - 8} />
      {children}
      <circle className="pd-startdot" cx={FX0} cy={y(1)} r={6} />
    </svg>
  );
}

/* ---------- the five steps ---------- */

function StepDraw() {
  const mine: LineShape = [
    { t: 0, r: 1 },
    { t: 15, r: 0.997 },
    { t: 35, r: 0.999 },
    { t: 60, r: 1.006 },
  ];
  return (
    <Base label="A line drawn from the start dot across the next hour">
      <path className="pd-mine-line tut-anim" pathLength={1} d={d(mine)} />
      <g className="tut-hand">
        <circle cx={fx(60)} cy={y(1.006)} r={11} />
      </g>
    </Base>
  );
}

function StepLock() {
  return (
    <div className="tut-life" role="img" aria-label="Draw until the market starts, then it plays for an hour, then it pays out">
      <div className="tut-phase draw">
        <span className="bar">
          <i />
        </span>
        <svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 20l4-1 11-11-3-3L5 16l-1 4zM14 6l3 3" />
        </svg>
        <b>Draw</b>
        <small>redraw any time</small>
      </div>
      <div className="tut-phase plays">
        <span className="bar" />
        <svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="5" y="10" width="14" height="10" rx="2" />
          <path d="M8 10V7a4 4 0 018 0v3" />
        </svg>
        <b>Locked, plays</b>
        <small>1 hour</small>
      </div>
      <div className="tut-phase paid">
        <span className="bar" />
        <svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8" />
          <path d="M12 7v10M9 10c0-1.5 6-1.5 6 0s-6 1.5-6 3 6 1.5 6 0" />
        </svg>
        <b>Paid</b>
        <small>2 minutes later</small>
      </div>
    </div>
  );
}

function StepPlay() {
  const mine: LineShape = [
    { t: 0, r: 1 },
    { t: 20, r: 0.997 },
    { t: 60, r: 1.004 },
  ];
  return (
    <Base label="The real price, white, plays out against your line, red, and other players' lines, grey">
      {BOTS.map((b) => (
        <path key={b.who} className="pd-crowd-line" d={d(b.shape)} />
      ))}
      <path className="pd-mine-line" d={d(mine)} />
      <path className="pd-real-line tut-anim slow" pathLength={1} d={d(REAL)} />
    </Base>
  );
}

function StepWin() {
  const rows = [
    { who: "You", acc: 82, res: "+$4.10", win: true, me: true },
    { who: "RS", acc: 76, res: "+$2.60", win: true },
    { who: "AK", acc: 64, res: "$5", mid: true },
    { who: "MJ", acc: 41, res: "−$5" },
    { who: "LT", acc: 22, res: "−$5" },
  ];
  return (
    <div
      className="tut-board"
      role="img"
      aria-label="Five players ranked by accuracy. The two above the middle win, the middle one gets their money back, the two below lose."
    >
      {rows.map((r) => (
        <div key={r.who} className={`tut-row ${r.win ? "win" : r.mid ? "mid" : "lose"}${r.me ? " me" : ""}`}>
          <span className="pd-av">{r.who}</span>
          <span className="pd-acc">
            <i style={{ width: `${r.acc}%` }} />
          </span>
          <b className="mono">{r.res}</b>
        </div>
      ))}
      <span className="tut-midline" style={{ left: "calc(46px + (100% - 120px) * 0.64)" }} aria-hidden="true">
        <small>middle</small>
      </span>
    </div>
  );
}

function StepTry({
  shape,
  setShape,
  shown,
  setShown,
}: {
  shape: LineShape | null;
  setShape: (s: LineShape | null) => void;
  shown: boolean;
  setShown: (b: boolean) => void;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const drawing = useRef<LineShape | null>(null);
  const pt = (e: React.PointerEvent) => {
    const b = ref.current!.getBoundingClientRect();
    const sx = ((e.clientX - b.left) / b.width) * W;
    const sy = ((e.clientY - b.top) / b.height) * H;
    const t = Math.min(LEN, Math.max(0, ((sx - FX0) / (FX1 - FX0)) * LEN));
    const r = 1 + ((H / 2 - sy) / (H / 2 - 18)) * RANGE;
    return { t, r: Math.min(1 + RANGE, Math.max(1 - RANGE, r)) };
  };
  const done = !!shape && shape[shape.length - 1]!.t >= LEN * 0.875;
  const scored =
    shown && shape
      ? [
          { who: "You", acc: scoreLine(shape, REAL, LEN).accuracy, me: true },
          ...BOTS.map((b) => ({ who: b.who, acc: scoreLine(b.shape, REAL, LEN).accuracy, me: false })),
        ].sort((a, b) => b.acc - a.acc)
      : [];
  const median = scored.length ? medianOf(scored.map((s) => s.acc)) : 0;
  const me = scored.find((s) => s.me);
  return (
    <div className="tut-try">
      <svg
        ref={ref}
        className={`tut-chart tut-pad${shown ? "" : " live"}`}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={shown ? "Your line against the real price" : "Practice pad: drag from the dot across the shaded area"}
        onPointerDown={(e) => {
          if (shown) return;
          (e.target as Element).setPointerCapture?.(e.pointerId);
          drawing.current = [{ t: 0, r: 1 }];
          const q = pt(e);
          if (q.t > 1) drawing.current.push(q);
          setShape([...drawing.current]);
        }}
        onPointerMove={(e) => {
          const cur = drawing.current;
          if (!cur) return;
          const q = pt(e);
          if (q.t > cur[cur.length - 1]!.t + 0.5) {
            drawing.current = [...cur, q];
            setShape(drawing.current);
          }
        }}
        onPointerUp={() => {
          const cur = drawing.current;
          drawing.current = null;
          const last = cur?.[cur.length - 1];
          if (cur && last && last.t >= LEN * 0.875 && last.t < LEN) setShape([...cur, { t: LEN, r: last.r }]);
        }}
      >
        <rect className="tut-future" x={FX0} y={8} width={FX1 - FX0} height={H - 16} rx={12} />
        <line className="tut-zero" x1={HX0} x2={FX1} y1={y(1)} y2={y(1)} />
        <HistCandles />
        <line className="tut-now" x1={FX0} x2={FX0} y1={8} y2={H - 8} />
        {shown && BOTS.map((b) => <path key={b.who} className="pd-crowd-line" d={d(b.shape)} />)}
        {shape && shape.length > 1 && <path className="pd-mine-line" d={d(shape)} />}
        {shown && <path className="pd-real-line tut-anim" pathLength={1} d={d(REAL)} />}
        {!shape && (
          <text className="tut-hint" x={(FX0 + FX1) / 2} y={y(1) + 50} textAnchor="middle">
            Drag from the dot
          </text>
        )}
        <circle className="pd-startdot" cx={FX0} cy={y(1)} r={7} />
      </svg>
      {shown && me ? (
        <div className={`tut-result ${me.acc > median ? "win" : me.acc < median ? "lose" : ""}`}>
          <b className="tut-big">
            #{scored.findIndex((s) => s.me) + 1} of {scored.length}
          </b>
          <span>
            {me.acc > median
              ? "Closer than the middle: you'd win."
              : me.acc < median
                ? "Further than the middle: you'd lose this one."
                : "Right on the middle: stake back."}
          </span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setShown(false);
              setShape(null);
            }}
          >
            Try again
          </button>
        </div>
      ) : (
        <button type="button" className="btn pri" disabled={!done} onClick={() => setShown(true)}>
          {done ? "Show the real price" : "Draw to the end first"}
        </button>
      )}
    </div>
  );
}

const STEPS = [
  { title: "Draw where the price goes", note: "Start at the dot. Drag across the next hour." },
  { title: "Lock it in before the start", note: "Change it as often as you like. At the start it's locked." },
  { title: "Watch it play out", note: "Your line against the real price, and everyone else's." },
  {
    title: "Closer than the middle wins",
    note: "Winners get their stake back plus the losers' money: more for closer lines. 5% fee.",
  },
  { title: "Try one", note: "A practice round against four players. No money." },
];

export function LineTutorial({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [shape, setShape] = useState<LineShape | null>(null);
  const [shown, setShown] = useState(false);
  const close = () => {
    markSeen();
    onClose();
  };
  const last = step === STEPS.length - 1;
  const s = STEPS[step]!;
  return (
    <Modal title="How Draw the line works" id="line-tut" onClose={close} className="tut">
      <div className="tut-step" key={step}>
        <div className="tut-art">
          {step === 0 && <StepDraw />}
          {step === 1 && <StepLock />}
          {step === 2 && <StepPlay />}
          {step === 3 && <StepWin />}
          {step === 4 && <StepTry shape={shape} setShape={setShape} shown={shown} setShown={setShown} />}
        </div>
        <h3 className="tut-title">{s.title}</h3>
        <p className="tut-note">{s.note}</p>
      </div>
      <div className="tut-foot">
        <div className="tut-dots" role="tablist" aria-label="Steps">
          {STEPS.map((x, i) => (
            <button
              type="button"
              key={x.title}
              role="tab"
              aria-selected={i === step}
              aria-label={`Step ${i + 1}: ${x.title}`}
              className={i === step ? "on" : ""}
              onClick={() => setStep(i)}
            />
          ))}
        </div>
        <span className="sp" />
        {step > 0 && (
          <button type="button" className="btn sm" onClick={() => setStep(step - 1)}>
            Back
          </button>
        )}
        <button type="button" className="btn pri sm" onClick={() => (last ? close() : setStep(step + 1))}>
          {last ? "Start drawing" : "Next"}
        </button>
      </div>
    </Modal>
  );
}
