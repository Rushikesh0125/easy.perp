import type { Pt } from "./types";

export function seeded(s: number) {
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Cosine interpolation through [t, multiplier] anchors. */
export function cosI(A: readonly (readonly [number, number])[], t: number): number {
  for (let i = 0; i < A.length - 1; i++) {
    const [t0, p0] = A[i]!;
    const [t1, p1] = A[i + 1]!;
    if (t >= t0 && t <= t1) {
      const u = t1 === t0 ? 0 : (t - t0) / (t1 - t0);
      return p0 + ((p1 - p0) * (1 - Math.cos(Math.PI * u))) / 2;
    }
  }
  return t < A[0]![0] ? A[0]![1] : A[A.length - 1]![1];
}

export function makeSeries(
  price: number,
  anchors: readonly (readonly [number, number])[],
  seed: number,
  noise: number,
  t0: number,
  t1: number,
  step = 0.25,
): Pt[] {
  const r = seeded(seed);
  const o: Pt[] = [];
  const n = Math.round((t1 - t0) / step);
  for (let i = 0; i <= n; i++) {
    const t = +(t0 + i * step).toFixed(3);
    const p = price * cosI(anchors, t) + (i && i < n ? (r() - 0.5) * price * noise : 0);
    o.push({ t, p });
  }
  return o;
}
