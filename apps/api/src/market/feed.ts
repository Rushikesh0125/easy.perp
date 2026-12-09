/* Market data for the app.
   - Candles: CoinGecko Solana pool OHLCV when a key is set, else Coinbase public candles; cached at the edge.
   - MarketFeed Durable Object: one instance fans out Jupiter mark prices to every connected browser over
     hibernating WebSockets, polling only while someone is connected. */

import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { getPrices } from "../live/chain";
import { configureMarketData } from "./config";

const TICK_MS = 2000;

export { cachedCandles, cachedCandleSet, fetchCandleRange, fetchCandles, GRANULARITY_HOURS, PRODUCTS } from "./candles";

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
    configureMarketData(this.env);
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
