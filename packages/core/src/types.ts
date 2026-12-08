export type Dir = "up" | "down";
/** A price point. History points from real candles also carry open/high/low (p is the close). */
export type Pt = { t: number; p: number; o?: number; h?: number; l?: number };
export type InputMode = "draw" | "updown";
export type EntryMode = "now" | "dip";
export type ExitMode = "tight" | "wide";

/** A tradable market (or a practice scenario, which has the same shape). */
export interface Market {
  sym: string;
  name: string;
  price: number;
  dp: number;
  /** Hourly carry rate: borrow fee (always paid) or funding rate (sign by side), per venue. */
  carry: number;
  /** Typical 4h move as a fraction of price. */
  vol4h: number;
  /** Largest exposure that fills near the quoted price (book depth or pool room), in USD. */
  cap: number;
  chg: number;
  hist: Pt[];
}

export interface VenueParams {
  id: string;
  label: string;
  feeOpen: number;
  feeOpenLimit: number;
  feeClose: number;
  /** Expected slippage / price impact on a market order, as a fraction. */
  impact: number;
  /** "borrow": the trader always pays the carry. "funding": longs pay when positive, shorts receive. */
  carryKind: "borrow" | "funding";
  carryLabel: string;
  /** Maintenance margin fraction used for the forced-close estimate. */
  mmr: number;
  minCollateral: number;
  maxLev: number;
  /** Per-market values that replace the market's own (carry rate, depth) or the venue-wide ones (leverage, margin). */
  bySym?: Record<string, { carry?: number; cap?: number; maxLev?: number; mmr?: number }>;
}

export interface TradeInput {
  m: Market;
  venue: VenueParams;
  mode: InputMode;
  path?: Pt[];
  dir?: Dir;
  horizon?: number;
  conf?: number;
  budget: number;
  entryMode: EntryMode;
  exitMode: ExitMode;
  lev: number;
  balance?: number;
  /** Planned exit set by the user (price). Ignored if on the wrong side of entry. */
  stopPrice?: number | null;
  /** Extra targets (prices) between entry and the final target; each closes an equal share. */
  targets?: number[] | null;
  /** Collateral the user chose (USD). Replaces risk-budget sizing; the market and balance caps still apply. */
  size?: number | null;
  /** The venue can't wait for a price (live Jupiter): always enter now. */
  noDip?: boolean;
}

export interface Overrides {
  entryMode?: EntryMode;
  exitMode?: ExitMode;
  lev?: number;
  budget?: number;
}

export interface Trade {
  tooFlat?: false;
  dir: Dir;
  g: 1 | -1;
  target: number;
  tEnd: number;
  dip: Pt | null;
  path: Pt[];
  entryMode: EntryMode;
  exitMode: ExitMode;
  entry: number;
  feeIn: number;
  stop: number;
  stopDist: number;
  conflict: { a: number; b: number } | null;
  risk: number;
  /** Exposure (position size) in USD. */
  E: number;
  cap: "vol" | "bal" | null;
  /** Sized from the collateral the user chose, not from the risk budget. */
  sized: boolean;
  lev: number;
  /** Collateral in USD. */
  coll: number;
  /** Collateral is under the venue minimum. */
  belowMin: boolean;
  gross: number;
  feeOpen: number;
  feeClose: number;
  fees: number;
  /** Carry over the horizon: positive = paid by the trader. */
  carry: number;
  net: number;
  loss: number;
  flat: number;
  liq: number;
  budget: number;
  /** All targets in order (extra ones first, the drawn end last), each with the share of the position it closes. */
  targets: { p: number; share: number }[];
  /** The planned exit was set by the user. */
  customExit: boolean;
  /** The planned exit is at or beyond the forced-close price, so it would never trigger first. */
  exitPastForced: boolean;
}

export type CalcResult = Trade | { tooFlat: true } | null;
export const isTrade = (c: CalcResult): c is Trade => !!c && !c.tooFlat;
