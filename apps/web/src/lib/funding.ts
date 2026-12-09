/* Funding check: what holding a perp costs per hour on the picked venue next to the big exchanges.
   Data: GET /api/funding/:sym (Phoenix's live rate, plus Binance/Bybit/OKX/Hyperliquid via CoinGecko). */
import { useEffect, useState } from "react";

export interface FundingQuote {
  exchange: string;
  label: string;
  symbol: string;
  /** Funding per hour as a fraction (positive: longs pay shorts). */
  perH: number;
  periodH: number;
  oi: number;
}
export interface FundingView {
  sym: string;
  asOf: string;
  phoenix: { perH: number } | null;
  others: FundingQuote[];
  source: string;
}

const REFRESH_MS = 60_000;
const memo = new Map<string, { at: number; v: FundingView }>();

/** null while loading or when the server has no comparison (no CoinGecko key): the check then stays hidden. */
export function useFunding(sym: string): FundingView | null {
  const [v, setV] = useState<FundingView | null>(() => memo.get(sym)?.v ?? null);
  useEffect(() => {
    let live = true;
    const load = async () => {
      const hit = memo.get(sym);
      if (hit && Date.now() - hit.at < REFRESH_MS) return live && setV(hit.v);
      try {
        const r = await fetch(`/api/funding/${sym}`);
        if (!r.ok) return live && setV(null);
        const j = (await r.json()) as FundingView;
        memo.set(sym, { at: Date.now(), v: j });
        if (live) setV(j);
      } catch {
        if (live) setV(null);
      }
    };
    setV(memo.get(sym)?.v ?? null);
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [sym]);
  return v;
}

/** Middle value (mean of the two middle ones for an even count); null for none. */
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** What one side pays (+) or earns (−) per $1,000 held for 24 hours at a funding rate per hour (positive: longs pay).
 *  A borrow fee is paid by both sides. */
export function dayCostPer1k(perH: number, side: "long" | "short", kind: "funding" | "borrow"): number {
  const longPays = perH * 1000 * 24;
  return kind === "borrow" ? Math.abs(longPays) : side === "long" ? longPays : -longPays;
}
