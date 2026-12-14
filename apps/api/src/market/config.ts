/* Market-data settings from env, applied per isolate. Call at every entry point: requests, Durable Object alarms. */
import type { Env } from "../env";
import { setCandlesProxy } from "./candles";
import { setCoingecko } from "./coingecko";

export function configureMarketData(env: Env) {
  setCandlesProxy(env.CANDLES_PROXY);
  setCoingecko(env.COINGECKO_API_KEY, env.COINGECKO_PLAN);
}
