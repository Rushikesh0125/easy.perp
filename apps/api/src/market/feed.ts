/* Market data for the app.
   - Candles: Coinbase public candles (no key), cached at the edge for 60s.
   - MarketFeed Durable Object: one instance fans out Jupiter mark prices to every connected browser over
     hibernating WebSockets, polling only while someone is connected. */

import { DurableObject } from "cloudflare:workers";
import { type Candle, fromCoinbase } from "@easyperp/core";
import type { Env } from "../env";
import { getPrices } from "../live/chain";

export const PRODUCTS: Record<string, string> = { SOL: "SOL-USD", ETH: "ETH-USD", BTC: "BTC-USD" };
const TICK_MS = 2000;

/** 15-minute closes for the last `hours` hours (max 75h per Coinbase request). */
export async function fetchCandles(sym: string, hours = 24, granularity = 900): Promise<Candle[]> {
  const product = PRODUCTS[sym];
  if (!product) throw new Error("unknown market");
  const end = Math.floor(Date.now() / 1000);
  const start = end - hours * 3600;
  const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=${granularity}&start=${start}&end=${end}`;
  const r = await fetch(url, { headers: { "user-agent": "easyperp/0.1", accept: "application/json" } });
  if (!r.ok) throw new Error(`candles ${r.status}`);
  return fromCoinbase((await r.json()) as number[][]);
}

/** Edge-cached candles. `caches` is undefined outside Workers (tests), so fall through. */
/** Allowed candle sizes (seconds) and how many hours of each we serve (≤ 300 candles per Coinbase request). */
export const GRANULARITY_HOURS: Record<number, number> = { 60: 2, 300: 6, 900: 24, 3600: 72 };

export async function cachedCandles(sym: string, granularity = 900): Promise<Candle[]> {
  const hours = GRANULARITY_HOURS[granularity] ?? 24;
  const g = GRANULARITY_HOURS[granularity] ? granularity : 900;
  const key = new Request(`https://cache.easyperp/candles/${sym}/${g}`);
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null;
  const hit = await cache?.match(key);
  if (hit) return (await hit.json()) as Candle[];
  const candles = await fetchCandles(sym, hours, g);
  // Shorter candles go stale sooner.
  await cache?.put(
    key,
    new Response(JSON.stringify(candles), { headers: { "cache-control": `max-age=${Math.min(60, g / 5)}` } }),
  );
  return candles;
}

export class MarketFeed extends DurableObject<Env> {
  override async fetch(req: Request) {
    if (req.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    const last = await this.ctx.storage.get<string>("last");
    if (last) pair[1].send(last);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 100);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async alarm() {
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return; // nobody listening: stop polling
    try {
      const msg = JSON.stringify({ type: "tick", ts: Date.now(), prices: await getPrices(this.env) });
      await this.ctx.storage.put("last", msg);
      for (const ws of sockets) {
        try {
          ws.send(msg);
        } catch {}
      }
    } catch (e) {
      console.error("feed tick failed", e);
    }
    await this.ctx.storage.setAlarm(Date.now() + TICK_MS);
  }

  override async webSocketMessage() {}
  override async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code, "bye");
    } catch {}
  }
}
