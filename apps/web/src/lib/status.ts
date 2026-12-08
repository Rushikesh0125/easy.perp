/* Can the market take this trade right now? Polls GET /api/status while live trading on Jupiter, and turns it into one
   plain sentence for the trade panel. The server checks the same things again when the order is placed. */
import { money } from "@easyperp/core";
import { create } from "zustand";
import { useApp } from "../store";

type Side = { busy: boolean; roomUsd: number };
type Markets = Record<string, { paused: boolean; up: Side; down: Side }>;

/** `prices: false` means we couldn't get live prices at all. */
export const useStatus = create<{ markets: Markets | null; prices: boolean; offline: boolean }>(() => ({
  markets: null,
  prices: true,
  offline: false,
}));

let timer: ReturnType<typeof setInterval> | null = null;

async function poll() {
  try {
    const r = await fetch("/api/status");
    if (!r.ok) throw new Error(String(r.status));
    const j = (await r.json()) as { prices: boolean; markets: Markets | null };
    useStatus.setState({ markets: j.markets, prices: j.prices, offline: false });
  } catch {
    useStatus.setState({ offline: typeof navigator !== "undefined" && !navigator.onLine, markets: null });
  }
}

/** Start or stop polling (every 20s) as live Jupiter trading turns on or off. */
export function watchStatus(on: boolean) {
  if (on && !timer) {
    poll();
    timer = setInterval(poll, 20_000);
  } else if (!on && timer) {
    clearInterval(timer);
    timer = null;
    useStatus.setState({ markets: null, prices: true, offline: false });
  }
}

export type Notice = { tone: "warn" | "stop"; text: string };

/** The one thing to tell the user about this trade, or null. "stop" notices block the confirm button. */
export function marketNotice(
  s: { markets: Markets | null; prices: boolean; offline: boolean },
  sym: string,
  dir: "up" | "down",
  sizeUsd: number,
): Notice | null {
  if (s.offline) return { tone: "stop", text: "You're offline. Reconnect to trade." };
  if (!s.prices) return { tone: "stop", text: "Live prices are unavailable right now. Try again in a moment." };
  const m = s.markets?.[sym];
  if (!m) return null;
  if (m.paused) return { tone: "stop", text: `Trading ${sym} is paused for a moment while prices catch up.` };
  const side = m[dir];
  if (sizeUsd > side.roomUsd)
    return side.roomUsd >= 10
      ? { tone: "stop", text: `Too big for this market right now. Keep exposure under ${money(side.roomUsd, 0)}.` }
      : { tone: "stop", text: `This market is full for ${dir === "up" ? "longs" : "shorts"} right now. Try again later.` };
  if (side.busy)
    return {
      tone: "warn",
      text: `Busy market: many traders are ${dir === "up" ? "long" : "short"} ${sym}, so keeping this open costs more than usual.`,
    };
  return null;
}

/** The notice for the trade being drawn, when live trading on Jupiter. */
export function useMarketNotice(sym: string, dir: "up" | "down", sizeUsd: number) {
  const live = useApp((s) => s.venueMode === "live" && s.venueId === "jupiter");
  const st = useStatus();
  return live ? marketNotice(st, sym, dir, sizeUsd) : null;
}
