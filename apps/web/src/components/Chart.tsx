import type { Pt } from "@easyperp/core";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { type ChartOpts, type ChartUI, clamp, type Geo, renderChart, resample, setEnd } from "../lib/chart";
import { toast } from "../store";

export interface DrawApi {
  can: () => boolean;
  tool: "draw" | "move";
  get: () => Pt[];
  /** Called once before a stroke or handle drag changes the path (for undo). */
  before: () => void;
  /** fresh = a new stroke (resets entry/exit choices); false = handle drag. */
  set: (p: Pt[], fresh: boolean) => void;
  /** Drag the planned exit (index "exit") or a target line (0-based index; the last one is the drawing's end). */
  level?: {
    before: () => void;
    set: (which: "exit" | number, price: number) => void;
  };
}

interface Props {
  id: string;
  opts: ChartOpts;
  draw?: DrawApi;
  label: string;
  className?: string;
  style?: React.CSSProperties;
  /** Rendered next to the svg and positioned at the conflict point (desktop only). */
  callout?: ReactNode;
}

export function Chart({ id, opts, draw, label, className, style, callout }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const coRef = useRef<HTMLDivElement>(null);
  const geo = useRef<Geo | null>(null);
  const ui = useRef<ChartUI>({ lock: null, draft: null, readout: null });
  const latest = useRef({ opts, draw });
  latest.current = { opts, draw };

  const redraw = () => {
    const svg = svgRef.current;
    if (!svg) return;
    const r = renderChart(svg, latest.current.opts, ui.current);
    if (!r) return;
    geo.current = r.geo;
    const co = coRef.current;
    if (co) {
      co.hidden = !r.callout;
      if (r.callout) {
        co.style.left = `${r.callout.left}px`;
        co.style.top = `${r.callout.top}px`;
      }
    }
  };

  useLayoutEffect(redraw);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    let w = 0,
      h = 0;
    const ro = new ResizeObserver(() => {
      if (Math.abs(svg.clientWidth - w) > 1 || Math.abs(svg.clientHeight - h) > 1) {
        w = svg.clientWidth;
        h = svg.clientHeight;
        redraw();
      }
    });
    ro.observe(svg);
    return () => ro.disconnect();
    // biome-ignore lint/correctness/useExhaustiveDependencies: redraw reads refs
  }, []);

  /* pointer drawing: drag from Now to draw; drag the end handle to adjust target and time */
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !draw) return;
    let drag: "d" | "h" | "exit" | number | null = null;
    const toSvg = (e: PointerEvent) => {
      const r = svg.getBoundingClientRect(),
        D = geo.current!;
      return { x: ((e.clientX - r.left) * D.W) / r.width, y: ((e.clientY - r.top) * D.H) / r.height };
    };
    const api = () => latest.current.draw!;
    const capture = (e: PointerEvent) => {
      try {
        svg.setPointerCapture(e.pointerId);
      } catch {}
    };
    const down = (e: PointerEvent) => {
      const D = geo.current;
      if (!D) return;
      const p = toSvg(e),
        path = api().get();
      // Grab the exit or a target line.
      const grab = (e.target as Element | null)?.closest?.("[data-grab]")?.getAttribute("data-grab");
      if (grab && api().level) {
        api().level!.before();
        drag = grab === "exit" ? "exit" : Number(grab.slice(1));
        ui.current.lock = { lo: D.lo, hi: D.hi };
        capture(e);
        e.preventDefault();
        return;
      }
      if (!api().can()) return;
      if (path.length > 1) {
        const en = path[path.length - 1]!;
        if (Math.hypot(p.x - D.x(en.t), p.y - D.y(en.p)) < 26) {
          api().before();
          drag = "h";
          ui.current.lock = { lo: D.lo, hi: D.hi };
          capture(e);
          e.preventDefault();
          return;
        }
      }
      if (api().tool !== "draw") return;
      if (p.x < D.x(0) - 14 || p.y > D.H - D.pb) return;
      e.preventDefault();
      capture(e);
      drag = "d";
      ui.current.lock = { lo: D.lo, hi: D.hi };
      ui.current.draft = [{ t: 0, p: D.P }];
      move(e);
    };
    let hoverFrame = 0;
    const move = (e: PointerEvent) => {
      const D = geo.current;
      if (!D) return;
      const p = toSvg(e);
      if (!drag) {
        // Hover: show price and time under the cursor (mouse/pen only; touch has no hover).
        if (e.pointerType === "touch" || !api().can()) return;
        const inside = p.x >= D.pl && p.x <= D.W - D.pr && p.y >= D.pt && p.y <= D.H - D.pb;
        ui.current.readout = inside ? { t: clamp(D.tOf(p.x), D.tMin, D.tMax), p: clamp(D.pOf(p.y), D.lo, D.hi) } : null;
        cancelAnimationFrame(hoverFrame);
        hoverFrame = requestAnimationFrame(redraw);
        return;
      }
      const t = clamp(D.tOf(p.x), 0, D.tMax),
        pr = clamp(D.pOf(p.y), D.lo, D.hi);
      if (drag === "exit" || typeof drag === "number") {
        api().level!.set(drag, pr);
        ui.current.readout = { t, p: pr };
        return;
      }
      if (drag === "d") {
        const d = ui.current.draft!,
          last = d[d.length - 1]!;
        if (t > last.t + D.tMax / 300) d.push({ t, p: pr });
        ui.current.readout = { t: Math.max(t, last.t), p: pr };
        redraw();
      } else {
        const nt = clamp(t, D.tMax * 0.08, D.tMax);
        api().set(setEnd(api().get(), nt, pr, D.P), false);
        ui.current.readout = { t: nt, p: pr };
      }
    };
    const up = () => {
      if (!drag) return;
      const kind = drag;
      drag = null;
      if (kind === "d") {
        const d = ui.current.draft!;
        if (d.length > 3 && d[d.length - 1]!.t > geo.current!.tMax * 0.07) {
          api().before();
          api().set(resample(d, geo.current!.P), true);
        } else if (d.length <= 3) toast("Drag further into the shaded area to draw a trade");
      }
      ui.current = { lock: null, draft: null, readout: null };
      redraw();
    };
    const leave = () => {
      if (!drag && ui.current.readout) {
        ui.current.readout = null;
        redraw();
      }
    };
    svg.addEventListener("pointerdown", down);
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerup", up);
    svg.addEventListener("pointercancel", up);
    svg.addEventListener("pointerleave", leave);
    return () => {
      svg.removeEventListener("pointerdown", down);
      svg.removeEventListener("pointermove", move);
      svg.removeEventListener("pointerup", up);
      svg.removeEventListener("pointercancel", up);
      svg.removeEventListener("pointerleave", leave);
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: handlers read refs
  }, [!!draw]);

  return (
    <div className={className} style={style}>
      <svg ref={svgRef} id={id} role="img" aria-label={label} />
      {callout && (
        <div className="callout" ref={coRef} hidden>
          {callout}
        </div>
      )}
    </div>
  );
}
