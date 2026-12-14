/* Live market data: real history (Coinbase via our API) plus Jupiter mark prices streamed over a WebSocket.
   History resolution follows the chart's time range (1m candles for 15m, 5m for 1h, 15m for 4h, 1h for 1d).
   Updates the shared MARKETS objects in place and bumps `mktVer` so screens re-render.
   If the API is unreachable, the simulated markets stay in place. */
import { type Candle, changePct, MARKETS, setClockBase, toHist, vol4hFrom } from "@easyperp/core";
import { SPAN_G, SPAN_PAST, type Span, useApp } from "../store";

const SYMS = ["SOL", "ETH", "BTC"] as const;
const BASE_G = 900; // 24h of 15m candles: 24h change and volatility
const candles: Record<string, Candle[]> = {};
const baseVol = Object.fromEntries(SYMS.map((s) => [s, MARKETS[s]!.vol4h])) as Record<string, number>;
const lastPrice: Record<string, number> = {};
let retry = 1000;
let started = false;

const nowSec = () => Math.floor(Date.now() / 1000);
function syncClock() {
  const d = new Date();
  setClockBase(d.getHours() * 60 + d.getMinutes());
}

function apply(sym: string, price: number) {
  const m = MARKETS[sym];
  const base = candles[`${sym}:${BASE_G}`];
  if (!m || !base?.length || !(price > 0)) return;
  lastPrice[sym] = price;
  const span = useApp.getState().span;
  const hist = candles[`${sym}:${SPAN_G[span]}`] ?? base;
  m.price = price;
  m.hist = toHist(hist, nowSec(), price, SPAN_PAST[span]);
  m.chg = changePct(base, price);
  m.vol4h = vol4hFrom(base, baseVol[sym]!);
}
const bump = () => useApp.setState((s) => ({ mktVer: s.mktVer + 1, priceSource: "live" }));

async function load(g: number) {
  const res = await Promise.all(
    SYMS.map((s) => fetch(`/api/candles/${s}?g=${g}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))),
  );
  for (const r of res as { sym: string; candles: Candle[] }[]) candles[`${r.sym}:${g}`] = r.candles;
  const src = (res as { source?: string }[]).find((r) => r.source)?.source ?? null;
  if (src !== useApp.getState().chartSource) useApp.setState({ chartSource: src });
}
/** Make sure the history for the current range is loaded, then redraw. */
async function ensureSpan(span: Span) {
  const g = SPAN_G[span];
  if (g !== BASE_G && !candles[`SOL:${g}`]) await load(g).catch(() => {});
  for (const s of SYMS) if (lastPrice[s]) apply(s, lastPrice[s]!);
  bump();
}

function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/stream`);
  ws.onopen = () => {
    retry = 1000;
  };
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data as string) as { type: string; prices: Record<string, number> };
      if (m.type !== "tick") return;
      syncClock();
      for (const s of SYMS) apply(s, m.prices[s]!);
      bump();
    } catch {}
  };
  ws.onclose = () => {
    setTimeout(connect, retry);
    retry = Math.min(30_000, retry * 2);
  };
}

/** Starts live data once. Safe to call more than once. */
export async function initMarketData() {
  if (started) return;
  started = true;
  try {
    const span = useApp.getState().span;
    const [prices] = await Promise.all([
      fetch("/api/prices").then((r) =>
        r.ok ? (r.json() as Promise<{ prices: Record<string, number> }>) : Promise.reject(r.status),
      ),
      load(BASE_G),
      SPAN_G[span] !== BASE_G ? load(SPAN_G[span]) : null,
    ]);
    syncClock();
    for (const s of SYMS) apply(s, prices.prices[s]!);
    bump();
    connect();
    // Refresh history: short candles more often.
    setInterval(() => {
      const g = SPAN_G[useApp.getState().span];
      load(BASE_G).catch(() => {});
      if (g !== BASE_G) load(g).catch(() => {});
    }, 60_000);
    // Range changes load the matching candle size.
    let prev = span;
    useApp.subscribe((s) => {
      if (s.span !== prev) {
        prev = s.span;
        ensureSpan(s.span);
      }
    });
  } catch {
    useApp.setState({ priceSource: "sim" });
  }
}
