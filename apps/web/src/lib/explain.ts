/* AI explanation for the trade preview. Debounced: asks only after the drawing settles, cancels stale
   requests, and memoises per input so toggling back is instant. Falls back silently to rule signals. */
import { type Signal, signalBalance } from "@easyperp/core";
import { useEffect, useState } from "react";

export interface Explained {
  source: "ai" | "rules";
  signals: Signal[];
  summary: string | null;
  balance: { share: number; label: string };
}

const memo = new Map<string, Explained>();

export function useExplain(input: Record<string, unknown> | null, delayMs = 700): Explained | null {
  const key = input ? JSON.stringify(input) : null;
  const [res, setRes] = useState<Explained | null>(key ? (memo.get(key) ?? null) : null);
  useEffect(() => {
    if (!key) return setRes(null);
    const hit = memo.get(key);
    if (hit) return setRes(hit);
    setRes(null);
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch("/api/explain", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: key,
          signal: ctl.signal,
        });
        if (!r.ok) return;
        const j = (await r.json()) as { source: "ai" | "rules"; signals: Signal[]; summary: string | null };
        if (!Array.isArray(j.signals) || !j.signals.length) return;
        const e: Explained = { source: j.source, signals: j.signals, summary: j.summary, balance: signalBalance(j.signals) };
        memo.set(key, e);
        if (memo.size > 200) memo.delete(memo.keys().next().value!);
        setRes(e);
      } catch {}
    }, delayMs);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [key, delayMs]);
  return res;
}
