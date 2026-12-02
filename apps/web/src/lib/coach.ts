/* Trade coach from the API: Claude's wording for the line notes and option trade-offs. The numbers and the
   options themselves are computed locally with core math, so the panel shows instantly and works without AI;
   this only swaps in checked wording when it arrives. Debounced, cancels stale requests, memoised. */
import type { LineNote, OptionId } from "@easyperp/core";
import { useEffect, useState } from "react";

export interface CoachText {
  source: "ai" | "rules";
  notes: LineNote[];
  takes: Partial<Record<OptionId, string>>;
  summary: string | null;
}

const memo = new Map<string, CoachText>();

export function useCoach(input: Record<string, unknown> | null, delayMs = 900): CoachText | null {
  const key = input ? JSON.stringify(input) : null;
  const [res, setRes] = useState<CoachText | null>(key ? (memo.get(key) ?? null) : null);
  useEffect(() => {
    if (!key) return setRes(null);
    const hit = memo.get(key);
    if (hit) return setRes(hit);
    setRes(null);
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch("/api/coach", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: key,
          signal: ctl.signal,
        });
        if (!r.ok) return;
        const j = (await r.json()) as {
          source: "ai" | "rules";
          notes: LineNote[];
          options: { id: OptionId; take: string }[];
          summary: string | null;
        };
        if (j.source !== "ai") return;
        const e: CoachText = {
          source: j.source,
          notes: Array.isArray(j.notes) ? j.notes : [],
          takes: Object.fromEntries((j.options ?? []).map((o) => [o.id, o.take])),
          summary: j.summary,
        };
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
