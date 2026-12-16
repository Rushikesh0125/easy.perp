/* Share cards: a 1200×630 PNG of a drawn trade against the real price, with the result. Drawn on a canvas in the
   app's dark palette (images don't follow the viewer's theme). Shared through the system share sheet where it can
   take files, otherwise downloaded. */
import type { Pt } from "@easyperp/core";
import { toast } from "../store";

export interface CardData {
  /** e.g. "Long SOL · 4h" */
  title: string;
  /** Big result line, e.g. "+$12.40" or "+1.8%". */
  result: string;
  good: boolean;
  /** Small line under the result, e.g. "Target reached · $72.10 → $73.40". */
  sub: string;
  /** Who: "@steadypivot42" or "easy.perp trader". */
  who: string;
  /** The drawing (dashed) and the real price (solid), same time axis (hours). */
  path: Pt[];
  actual?: Pt[];
  hist?: Pt[];
}

const C = {
  // Daybreak dark: black card, porcelain text (concepts/brand-kit/daybreak/tokens).
  bg: "#070708",
  s1: "#0D0D0F",
  ink: "#F5F5F2",
  tx2: "#9B9B96",
  tx3: "#7A7A76",
  gain: "#8FE3B5",
  loss: "#FF8F7D",
  brand: "#E8452C",
  line: "rgba(245,245,242,.14)",
};

export function drawCard(d: CardData, scale = 1): HTMLCanvasElement {
  const W = 1200,
    H = 630;
  const cv = document.createElement("canvas");
  cv.width = W * scale;
  cv.height = H * scale;
  const g = cv.getContext("2d")!;
  g.scale(scale, scale);
  g.fillStyle = C.bg;
  g.fillRect(0, 0, W, H);

  // header: the Daybreak wordmark, whose full stop is the mark
  wordmark(g, 56, 76, 30);
  g.font = "500 22px 'IBM Plex Mono', ui-monospace, monospace";
  g.fillStyle = C.tx2;
  g.textAlign = "right";
  g.fillText(d.who, W - 56, 74);
  g.textAlign = "left";

  // title + result
  g.fillStyle = C.ink;
  g.font = "800 44px Archivo, system-ui, sans-serif";
  g.fillText(d.title, 56, 160);
  g.fillStyle = d.good ? C.gain : C.loss;
  // Shrink the result to fit left of the chart.
  let fs = 92;
  g.font = `800 ${fs}px Archivo, system-ui, sans-serif`;
  while (fs > 44 && g.measureText(d.result).width > 480) {
    fs -= 4;
    g.font = `800 ${fs}px Archivo, system-ui, sans-serif`;
  }
  g.fillText(d.result, 56, 262);
  g.fillStyle = C.tx2;
  g.font = "500 22px 'IBM Plex Mono', ui-monospace, monospace";
  wrap(g, d.sub, 56, 306, 470, 30);

  // chart box
  const bx = 560,
    by = 120,
    bw = 584,
    bh = 420;
  g.fillStyle = C.s1;
  roundRect(g, bx, by, bw, bh, 16);
  g.fill();
  g.strokeStyle = C.ink;
  g.lineWidth = 2;
  g.stroke();
  const all = [...(d.hist ?? []), ...(d.actual ?? []), ...d.path];
  if (all.length > 1) {
    const t0 = Math.min(...all.map((q) => q.t)),
      t1 = Math.max(...all.map((q) => q.t));
    let p0 = Math.min(...all.map((q) => q.p)),
      p1 = Math.max(...all.map((q) => q.p));
    const pad = (p1 - p0 || p1 * 0.01) * 0.15;
    p0 -= pad;
    p1 += pad;
    const xAt = (t: number) => bx + 24 + ((t - t0) / (t1 - t0 || 1)) * (bw - 48);
    const yAt = (p: number) => by + bh - 24 - ((p - p0) / (p1 - p0 || 1)) * (bh - 48);
    // grid
    g.strokeStyle = C.line;
    g.lineWidth = 1;
    for (let k = 1; k < 4; k++) {
      g.beginPath();
      g.moveTo(bx + 12, by + (bh * k) / 4);
      g.lineTo(bx + bw - 12, by + (bh * k) / 4);
      g.stroke();
    }
    // now / entry line
    const tn = d.path[0]!.t;
    g.strokeStyle = C.tx3;
    g.setLineDash([4, 6]);
    g.beginPath();
    g.moveTo(xAt(tn), by + 14);
    g.lineTo(xAt(tn), by + bh - 14);
    g.stroke();
    g.setLineDash([]);
    const line = (pts: Pt[], color: string, w: number, dash: number[] = []) => {
      if (pts.length < 2) return;
      g.strokeStyle = color;
      g.lineWidth = w;
      g.lineJoin = "round";
      g.lineCap = "round";
      g.setLineDash(dash);
      g.beginPath();
      for (const [i, q] of pts.entries()) i ? g.lineTo(xAt(q.t), yAt(q.p)) : g.moveTo(xAt(q.t), yAt(q.p));
      g.stroke();
      g.setLineDash([]);
    };
    line(d.hist ?? [], C.tx3, 2.5);
    line(d.path, C.ink, 4, [12, 10]);
    line(d.actual ?? [], d.good ? C.gain : C.loss, 4.5);
    // legend
    g.font = "500 17px 'IBM Plex Mono', ui-monospace, monospace";
    let lx = bx + 24;
    if (d.path.length > 1) {
      g.fillStyle = C.ink;
      g.fillText("- - drawn", lx, by + bh + 34);
      lx += 146;
    }
    g.fillStyle = d.good ? C.gain : C.loss;
    g.fillText("── real price", lx, by + bh + 34);
  }

  g.fillStyle = C.tx3;
  g.font = "500 18px 'IBM Plex Mono', ui-monospace, monospace";
  g.fillText("Draw your trade. Jupiter Perps on Solana.", 56, H - 56);
  return cv;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

// "easy.perp" with the Daybreak dot as its full stop (small-cut proportions, see concepts/brand-kit/daybreak).
// The flame part sits above the baseline; a thin gap, then the ink reflection dips below it.
function wordmark(g: CanvasRenderingContext2D, x: number, baseline: number, size: number) {
  g.save();
  g.fillStyle = C.ink;
  g.font = `560 ${size}px Archivo, system-ui, sans-serif`;
  g.letterSpacing = `${-0.02 * size}px`;
  g.fillText("easy", x, baseline);
  const r = size * 0.17; // dot radius, ~0.34em across
  const cx = x + g.measureText("easy").width + size * 0.03 + r;
  const cy = baseline - r * 0.518; // gap centre sits on the baseline
  const flameEdge = cy + r * 0.4286;
  const reflTop = cy + r * 0.6076;
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.save();
  g.clip();
  g.fillStyle = C.brand;
  g.fillRect(cx - r, cy - r, 2 * r, flameEdge - (cy - r));
  g.fillStyle = C.ink;
  g.fillRect(cx - r, reflTop, 2 * r, cy + r - reflTop);
  g.restore();
  g.fillStyle = C.ink;
  g.fillText("perp", cx + r + size * 0.03, baseline);
  g.restore();
}

function wrap(g: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, lh: number) {
  let line = "";
  for (const word of text.split(" ")) {
    const t = line ? `${line} ${word}` : word;
    if (g.measureText(t).width > max && line) {
      g.fillText(line, x, y);
      y += lh;
      line = word;
    } else line = t;
  }
  if (line) g.fillText(line, x, y);
}

/** Shares the card as a PNG (system share sheet with the file), or downloads it. */
export async function shareCard(d: CardData, filename = "easyperp-trade.png") {
  await document.fonts?.ready.catch(() => {});
  const blob = await new Promise<Blob | null>((res) => drawCard(d, 2).toBlob(res, "image/png"));
  if (!blob) return toast("Couldn't make the image");
  const file = new File([blob], filename, { type: "image/png" });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: d.title, text: `${d.title} ${d.result} on easy.perp` });
      return;
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast("Image saved. Post it anywhere.");
}
