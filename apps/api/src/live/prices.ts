/* Mark prices for SOL, ETH and BTC.
   - getPrices: for display (chart stream, positions list). Falls back to the last good value if every source fails.
   - tradePrices: for anything that builds a transaction or validates an order. It only returns prices fetched within
     TRADE_MAX_AGE_MS, never the stale fallback, so we never set a trade's price limit from an old number.
   Sources in order: Jupiter's price API (what Jupiter Perps fills against), CoinGecko onchain token prices (when a key
   is set), Coinbase, Binance (USDT ≈ USD, backup).
   Every source must return a positive, finite price for all three markets or it is skipped. */
import { fetchMarketPrices } from "@easyperp/jupiter";
import { coingeckoOn, coingeckoPrices } from "../market/coingecko";

export type Sym = "SOL" | "ETH" | "BTC";
export type Prices = Record<Sym, number>;
const SYMS: Sym[] = ["SOL", "ETH", "BTC"];

/** How old a price may be when we use it to build or check a trade. */
export const TRADE_MAX_AGE_MS = 10_000;
/** Display reuse window, so the stream and requests don't hammer the free APIs. */
const DISPLAY_REUSE_MS = 1500;

export class PriceUnavailable extends Error {
  constructor() {
    super("We can't get a live price right now, so nothing was sent. Try again in a moment.");
  }
}

const valid = (v: Partial<Prices>): v is Prices => SYMS.every((s) => Number.isFinite(v[s]) && (v[s] as number) > 0);

type Source = (fetcher: typeof fetch) => Promise<Prices>;
const jupiter: Source = async (f) => fetchMarketPrices(f);
const coinbase: Source = async (f) => {
  const pairs = { SOL: "SOL-USD", ETH: "ETH-USD", BTC: "BTC-USD" } as const;
  const e = await Promise.all(
    SYMS.map(async (s) => {
      const r = await f(`https://api.exchange.coinbase.com/products/${pairs[s]}/ticker`, {
        headers: { "user-agent": "easyperp/0.1" },
      });
      return [s, Number(((await r.json()) as { price?: string }).price)] as const;
    }),
  );
  return Object.fromEntries(e) as Prices;
};
const binance: Source = async (f) => {
  const r = await f(
    `https://api.binance.com/api/v3/ticker/price?symbols=${encodeURIComponent('["SOLUSDT","ETHUSDT","BTCUSDT"]')}`,
  );
  const rows = (await r.json()) as { symbol: string; price: string }[];
  const by = Object.fromEntries(rows.map((x) => [x.symbol, Number(x.price)]));
  return { SOL: by.SOLUSDT, ETH: by.ETHUSDT, BTC: by.BTCUSDT } as Prices;
};
const coingecko: Source = async (f) => {
  if (!coingeckoOn()) throw new Error("coingecko off");
  return (await coingeckoPrices(f)) as Prices;
};
export const SOURCES: Source[] = [jupiter, coingecko, coinbase, binance];

export function createPriceBook(fetcher: typeof fetch = fetch, now: () => number = Date.now, sources: Source[] = SOURCES) {
  let last: { at: number; v: Prices } | null = null;

  async function refresh(): Promise<Prices | null> {
    for (const src of sources) {
      try {
        const v = await src(fetcher);
        if (valid(v)) {
          last = { at: now(), v };
          return v;
        }
      } catch {}
    }
    return null;
  }

  return {
    /** Display prices: fresh if possible, otherwise the last good value. */
    async get(): Promise<Prices> {
      if (last && now() - last.at < DISPLAY_REUSE_MS) return last.v;
      const v = await refresh();
      if (v) return v;
      if (last) return last.v;
      throw new PriceUnavailable();
    },
    /** Trade prices: fetched within TRADE_MAX_AGE_MS, or PriceUnavailable. Never the stale fallback. */
    async trade(maxAgeMs = TRADE_MAX_AGE_MS): Promise<Prices> {
      if (last && now() - last.at <= Math.min(maxAgeMs, DISPLAY_REUSE_MS)) return last.v;
      const v = await refresh();
      if (v) return v;
      throw new PriceUnavailable();
    },
  };
}

const book = createPriceBook();
export const getPrices = () => book.get();
export const tradePrices = () => book.trade();
