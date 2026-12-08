import { vol4hFrom } from "./history";
import realData from "./scenarios.real.json";
import { makeSeries } from "./series";
import type { Market, Pt } from "./types";

type Anchors = readonly (readonly [number, number])[];
type Def = Omit<Market, "hist"> & { anchors: Anchors };

/** Simulated markets. carry = hourly borrow rate (Jupiter, always paid), from mainnet 2026-11-20 (~11–13% APR). */
const DEFS: Def[] = [
  {
    sym: "SOL",
    name: "Solana",
    price: 98.4,
    dp: 2,
    carry: 0.0000151,
    vol4h: 0.031,
    cap: 250_000,
    chg: 1.2,
    anchors: [
      [-12, 1.028],
      [-10.5, 1.021],
      [-9, 1.007],
      [-7, 0.977],
      [-5.5, 0.994],
      [-4, 1.005],
      [-3, 0.987],
      [-1.5, 0.998],
      [-0.75, 1.009],
      [0, 1],
    ],
  },
  {
    sym: "ETH",
    name: "Ether",
    price: 3250,
    dp: 2,
    carry: 0.0000128,
    vol4h: 0.024,
    cap: 250_000,
    chg: 0.6,
    anchors: [
      [-12, 0.986],
      [-10, 0.979],
      [-8, 0.991],
      [-6, 0.988],
      [-4, 1.004],
      [-2.5, 0.995],
      [-1, 1.006],
      [0, 1],
    ],
  },
  {
    sym: "BTC",
    name: "Bitcoin",
    price: 64200,
    dp: 0,
    carry: 0.0000146,
    vol4h: 0.017,
    cap: 500_000,
    chg: -0.4,
    anchors: [
      [-12, 1.011],
      [-9, 1.006],
      [-7, 0.997],
      [-5, 1.002],
      [-3, 1.007],
      [-1, 0.997],
      [0, 1],
    ],
  },
];

export const MARKETS: Record<string, Market> = {};
for (const { anchors, ...d } of DEFS) {
  const hist = makeSeries(d.price, anchors, d.sym.charCodeAt(0) * 7 + 3, 0.0042, -12, 0);
  hist[hist.length - 1]!.p = d.price;
  MARKETS[d.sym] = { ...d, hist };
}
export const MARKET_LIST = Object.values(MARKETS);

export interface Scenario extends Market {
  id: string;
  title: string;
  date: string;
  lesson: string;
  /** The known future, used to reveal what happened. */
  actual: Pt[];
  /** Minute of day (UTC) at "now", for the chart clock. */
  base?: number;
}

const SCN: {
  id: string;
  sym: string;
  title: string;
  date: string;
  price: number;
  anchors: Anchors;
  future: Anchors;
  lesson: string;
}[] = [
  {
    id: "dip",
    sym: "SOL",
    title: "Dip, then rally",
    date: "Replay A",
    price: 98.4,
    anchors: [
      [-12, 1.02],
      [-9, 1.004],
      [-7, 0.982],
      [-5, 0.996],
      [-3, 0.99],
      [-1.5, 1.006],
      [0, 1],
    ],
    future: [
      [0, 1],
      [0.6, 0.986],
      [1.3, 0.9725],
      [2, 0.983],
      [3, 1.03],
      [4, 1.077],
      [5, 1.07],
      [6, 1.082],
    ],
    lesson: "The dip came first. A tight exit closed the trade before the rally.",
  },
  {
    id: "fake",
    sym: "ETH",
    title: "Fake breakout",
    date: "Replay B",
    price: 3250,
    anchors: [
      [-12, 0.97],
      [-9, 0.982],
      [-6, 0.978],
      [-4, 0.99],
      [-2, 0.995],
      [0, 1],
    ],
    future: [
      [0, 1],
      [0.8, 1.012],
      [1.6, 1.018],
      [2.4, 1.001],
      [3.4, 0.984],
      [4.5, 0.976],
      [6, 0.98],
    ],
    lesson: "The breakout faded. Waiting for confirmation would have avoided the drop.",
  },
];

/** The prototype's simulated scenarios (kept so tests can reproduce the prototype exactly). */
export const SIM_SCENARIOS: Scenario[] = SCN.map((s, i) => {
  const m = MARKETS[s.sym]!;
  const hist = makeSeries(s.price, s.anchors, 40 + i * 9, 0.004, -12, 0);
  hist[hist.length - 1]!.p = s.price;
  const actual = makeSeries(s.price, s.future, 90 + i * 5, 0.003, 0, 6, 0.125);
  actual[0]!.p = s.price;
  return { ...m, id: s.id, title: s.title, date: s.date, lesson: s.lesson, price: s.price, hist, actual };
});

/** Real scenarios built by `pnpm --filter @easyperp/core scenarios` from Coinbase 15-minute candles. */
type RealScn = {
  id: string;
  sym: string;
  title: string;
  date: string;
  price: number;
  lesson: string;
  hist: number[][];
  actual: number[][];
};
export const REAL_SCENARIOS: Scenario[] = (realData as { scenarios: RealScn[] }).scenarios.map((s) => {
  const m = MARKETS[s.sym]!;
  const hist = s.hist.map(([t, p]) => ({ t: t!, p: p! }));
  const vol4h = vol4hFrom(
    hist.map((q) => [q.t * 3600, q.p] as [number, number]),
    m.vol4h,
  );
  return {
    ...m,
    id: s.id,
    title: s.title,
    date: s.date,
    lesson: s.lesson,
    price: s.price,
    vol4h,
    chg: 0,
    hist,
    base: (([, h, mi]) => (h ? +h * 60 + +mi! : undefined))(s.date.match(/(\d{2}):(\d{2}) UTC/) ?? []),
    actual: s.actual.map(([t, p]) => ({ t: t!, p: p! })),
  };
});

/** Practice uses real history when available. */
export const SCENARIOS: Scenario[] = REAL_SCENARIOS.length ? REAL_SCENARIOS : SIM_SCENARIOS;
