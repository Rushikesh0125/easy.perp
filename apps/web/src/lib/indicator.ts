/* Indicator for the trade chart from the API: series and marks computed for the chart's candle size, a reading
   for the current regime, and (with a drawn trade) whether the indicator agrees. Debounced, cancels stale
   requests, memoised per input, refreshed every minute so the series stays current. The live price is sent but
   left out of the memo key, so price ticks don't refetch. */
import type { IndKind, Reading, Regime, Verdict } from "@easyperp/core";
import { useEffect, useState } from "react";
import type { IndDraw } from "./chart";

export interface IndData extends IndDraw {
  kind: IndKind;
  settingsWhy: string;
  regime: Regime;
  source: "ai" | "rules";
  reading: Reading;
  verdict: Verdict | null;
  /** Recent candle starts and closes, for running the indicator along a drawn line. */
  base: { t: number[]; c: number[] };
  dp: number;
  /** Computed values the reading is based on (drive the gauges). */
  facts: Record<string, number | string | boolean>;
}

export interface IndState {
  data: IndData | null;
  /** The market, view and indicator `data` is for. */
  for?: string;
  loading: boolean;
  error: string | null;
}

const memo = new Map<string, { at: number; data: IndData }>();
const FRESH_MS = 60_000;

export function useIndicator(
  req: { sym: string; span: number; ind: IndKind | null },
  trade: (Record<string, unknown> & { clientPrice?: number }) | null,
  delayMs = 600,
): IndState {
  const { clientPrice, ...tradeKey } = trade ?? {};
  const view = JSON.stringify(req);
  const key = req.ind ? JSON.stringify({ ...req, trade: trade ? tradeKey : null }) : null;
  const body = key ? JSON.stringify({ ...req, trade: trade ? { ...tradeKey, clientPrice } : null }) : null;
  const [st, setSt] = useState<IndState>({ data: key ? (memo.get(key)?.data ?? null) : null, loading: false, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), FRESH_MS);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (!key) return setSt({ data: null, loading: false, error: null });
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < FRESH_MS) return setSt({ data: hit.data, for: view, loading: false, error: null });
    // Keep showing the same market/view/indicator while it reloads (no flicker on trade edits).
    setSt((s) => ({ data: hit?.data ?? (s.for === view ? s.data : null), for: view, loading: true, error: null }));
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch("/api/indicator", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: ctl.signal,
        });
        const j = (await r.json().catch(() => null)) as (IndData & { error?: string }) | null;
        if (!r.ok || !j || !Array.isArray(j.lines)) {
          setSt((s) => ({ ...s, loading: false, error: j?.error ?? "Indicator unavailable" }));
          return;
        }
        memo.set(key, { at: Date.now(), data: j });
        if (memo.size > 100) memo.delete(memo.keys().next().value!);
        setSt({ data: j, for: view, loading: false, error: null });
      } catch (e) {
        if ((e as Error).name !== "AbortError") setSt((s) => ({ ...s, loading: false, error: "Indicator unavailable" }));
      }
    }, delayMs);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [key, tick, delayMs]);
  return st;
}
