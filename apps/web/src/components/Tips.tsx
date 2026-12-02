import { useEffect, useRef } from "react";

/** One tooltip for the whole app. Any element with data-tip shows it on hover, focus or tap. */
export function TipLayer() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    let tipFor: Element | null = null;
    const show = (t: HTMLElement) => {
      const txt = t.dataset.tip;
      if (!txt) return hide();
      tipFor = t;
      el.textContent = txt;
      el.hidden = false;
      const r = t.getBoundingClientRect(),
        w = el.offsetWidth,
        h = el.offsetHeight;
      const x = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2));
      let y = r.bottom + 8;
      if (y + h > innerHeight - 8) y = r.top - h - 8;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    };
    const hide = () => {
      el.hidden = true;
      tipFor = null;
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const t = (e.target as Element).closest<HTMLElement>("[data-tip]");
      if (t && t !== tipFor) show(t);
      else if (!t && tipFor) hide();
    };
    const focus = (e: FocusEvent) => {
      const t = (e.target as Element).closest<HTMLElement>("[data-tip]");
      t ? show(t) : hide();
    };
    const tap = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      const t = (e.target as Element).closest<HTMLElement>("[data-tip]");
      t && !t.matches("button") ? show(t) : hide();
    };
    const click = () => hide();
    const key = (e: KeyboardEvent) => e.key === "Escape" && hide();
    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", focus);
    document.addEventListener("pointerdown", tap);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("pointerdown", tap);
      document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", key);
    };
  }, []);
  return <div ref={ref} className="tipbox" role="tooltip" hidden />;
}
