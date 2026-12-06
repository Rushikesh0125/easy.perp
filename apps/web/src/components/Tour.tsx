/* First-run walkthrough on the Trade screen: three short steps pointing at the Now line, the drag, and the trade
   panel. Shown once (until finished or skipped), never while a trade is drawn. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const KEY = "ep.tour";
const STEPS: { sel: string[]; side: "left" | "right" | "below"; title: string; text: string }[] = [
  {
    sel: [".c-now"],
    side: "right",
    title: "This is Now",
    text: "Left of this line is what the price did. The shaded area to the right is the future.",
  },
  {
    sel: [".c-start", ".c-now"],
    side: "left",
    title: "Drag from the dot",
    text: "Press on the dot and drag into the shaded area, to where you think the price goes and by when.",
  },
  {
    sel: [".rail .pv-h", ".rail"],
    side: "left",
    title: "Your trade shows here",
    text: "What you put in, your target and your exit. Nothing opens until you confirm.",
  },
];

const done = () => {
  try {
    return localStorage.getItem(KEY) === "done";
  } catch {
    return true;
  }
};

export function Tour({ active, drawn }: { active: boolean; drawn: boolean }) {
  const [step, setStep] = useState(() => (done() ? -1 : 0));
  const [pos, setPos] = useState<{ x: number; y: number; arrow: "l" | "r" | "t" } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const finish = () => {
    try {
      localStorage.setItem(KEY, "done");
    } catch {}
    setStep(-1);
  };
  // Drawing during the first steps skips to the last one, which points at the new trade.
  useEffect(() => {
    if (drawn && step >= 0 && step < STEPS.length - 1) setStep(STEPS.length - 1);
  }, [drawn, step]);
  const on = active && step >= 0 && (!drawn || step === STEPS.length - 1);
  const st = on ? STEPS[step]! : null;

  // Place the card next to the step's element, kept inside the window.
  useLayoutEffect(() => {
    if (!st) return;
    const place = () => {
      const el = st.sel.map((q) => document.querySelector(q)).find(Boolean);
      const c = card.current;
      if (!el || !c) return setPos(null);
      const r = el.getBoundingClientRect(),
        w = c.offsetWidth,
        h = c.offsetHeight;
      const fit = (x: number, y: number) => ({
        x: Math.max(8, Math.min(innerWidth - w - 8, x)),
        y: Math.max(8, Math.min(innerHeight - h - 8, y)),
      });
      if (innerWidth < 720) return setPos({ ...fit((innerWidth - w) / 2, r.top + Math.min(r.height, 120) + 12), arrow: "t" });
      if (st.side === "left") return setPos({ ...fit(r.left - w - 14, r.top + 10), arrow: "r" });
      setPos({ ...fit(r.right + 14, r.top + Math.min(r.height / 2, 160) - h / 2), arrow: "l" });
    };
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [st]);

  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && finish();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [on]);

  if (!st) return null;
  return (
    <div
      ref={card}
      className={`tour arrow-${pos?.arrow ?? "l"}`}
      role="dialog"
      aria-label={`Getting started, step ${step + 1} of ${STEPS.length}`}
      style={pos ? { left: pos.x, top: pos.y } : { visibility: "hidden" }}
    >
      <span className="tour-n">
        {step + 1} / {STEPS.length}
      </span>
      <b>{st.title}</b>
      <p>{st.text}</p>
      <div className="tour-b">
        <button type="button" className="link" onClick={finish}>
          Skip
        </button>
        <button type="button" className="btn sm" onClick={() => (step + 1 < STEPS.length ? setStep(step + 1) : finish())}>
          {step + 1 < STEPS.length ? "Next" : "Got it"}
        </button>
      </div>
    </div>
  );
}
