/* CoinGecko API: Solana onchain market data. No Workers-only imports, so tests can load it.
   - Candles: OHLCV of the deepest Solana DEX pool for each market, priced in USD for that market's token.
   - Prices: onchain USD token prices for the same mints the perps venues use.
   Off until COINGECKO_API_KEY is set; callers then fall back to the other sources. */

/** Mints of the market tokens (the JLP custodies): SOL, Wormhole ETH, Wormhole BTC. */
export const MINTS: Record<string, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
};

/** Deepest Solana pool per market (checked 2026-12-09 via /onchain/networks/solana/tokens/{mint}/pools).
 *  Picked by hand: the top pool by liquidity can be an unrelated token paired with SOL. */
export const POOLS: Record<string, string> = {
  SOL: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", // SOL/USDC, Orca
  ETH: "HktfL7iwGKT5QHjywQkcDnZXScoh811k7akrMZJkCcEF", // WETH/SOL, Orca
  BTC: "B5EwJVDuAauzUEEdwvbuXzbFFgEYnUqqS37TUM1c4PQA", // WBTC/SOL, Orca
};

type Config = { key: string; plan: "pro" | "demo" } | null;
let cfg: Config = null;

/** plan "demo" uses the free Demo API; anything else (default) uses the paid Pro API, e.g. the hackathon Analyst key. */
export function setCoingecko(key: string | undefined, plan?: string) {
  cfg = key ? { key, plan: plan === "demo" ? "demo" : "pro" } : null;
}
export const coingeckoOn = () => cfg !== null;

async function get<T>(path: string, fetcher: typeof fetch = fetch): Promise<T> {
  if (!cfg) throw new Error("coingecko off");
  const base = cfg.plan === "demo" ? "https://api.coingecko.com/api/v3" : "https://pro-api.coingecko.com/api/v3";
  const header = cfg.plan === "demo" ? "x-cg-demo-api-key" : "x-cg-pro-api-key";
  const r = await fetcher(base + path, { headers: { accept: "application/json", [header]: cfg.key } });
  if (!r.ok) throw new Error(`coingecko ${r.status}`);
  return (await r.json()) as T;
}

/** Our candle sizes (seconds) as CoinGecko's onchain OHLCV timeframe + aggregate. */
const TIMEFRAMES: Record<number, [string, number]> = {
  60: ["minute", 1],
  300: ["minute", 5],
  900: ["minute", 15],
  3600: ["hour", 1],
  14400: ["hour", 4],
  86400: ["day", 1],
};

/** Pool OHLCV as Coinbase rows: [time, low, high, open, close, volume], newest first (at most 1000 candles). */
export async function coingeckoRows(
  sym: string,
  start: number,
  end: number,
  granularity: number,
  fetcher: typeof fetch = fetch,
): Promise<number[][]> {
  const pool = POOLS[sym];
  const tf = TIMEFRAMES[granularity];
  if (!pool || !tf) throw new Error("unsupported");
  const limit = Math.min(1000, Math.ceil((end - start) / granularity) + 1);
  const q = `aggregate=${tf[1]}&before_timestamp=${end}&limit=${limit}&currency=usd&token=${MINTS[sym]}`;
  const j = await get<{ data?: { attributes?: { ohlcv_list?: number[][] } } }>(
    `/onchain/networks/solana/pools/${pool}/ohlcv/${tf[0]}?${q}`,
    fetcher,
  );
  const rows = j.data?.attributes?.ohlcv_list;
  if (!Array.isArray(rows)) throw new Error("coingecko candles: no data");
  // CoinGecko rows are [time, open, high, low, close, volume].
  return rows.map((k) => [k[0]!, k[3]!, k[2]!, k[1]!, k[4]!, k[5]!]).filter((k) => k[0]! >= start && k[0]! <= end);
}

/** Onchain USD prices for the market tokens. */
export async function coingeckoPrices(fetcher: typeof fetch = fetch): Promise<Record<string, number>> {
  const syms = Object.keys(MINTS);
  const j = await get<{ data?: { attributes?: { token_prices?: Record<string, string> } } }>(
    `/onchain/simple/networks/solana/token_price/${syms.map((s) => MINTS[s]).join(",")}`,
    fetcher,
  );
  const tp = j.data?.attributes?.token_prices ?? {};
  // CoinGecko may return the keys lowercased.
  const by = Object.fromEntries(Object.entries(tp).map(([k, v]) => [k.toLowerCase(), Number(v)]));
  return Object.fromEntries(syms.map((s) => [s, by[MINTS[s]!.toLowerCase()] ?? NaN]));
}

/** Exchanges we compare funding against, with how often each settles. CoinGecko reports funding_rate as percent per
 *  settlement period but not the period itself, so only exchanges with a known period are used (checked 2026-12-09:
 *  Binance, Bybit and OKX settle these markets every 8 hours, Hyperliquid every hour). */
export const FUNDING_EXCHANGES: Record<string, { label: string; periodH: number }> = {
  binance_futures: { label: "Binance", periodH: 8 },
  bybit: { label: "Bybit", periodH: 8 },
  okex_swap: { label: "OKX", periodH: 8 },
  hyperliquid: { label: "Hyperliquid", periodH: 1 },
};

export type FundingQuote = {
  exchange: string;
  label: string;
  /** Market symbol on that exchange, e.g. SOLUSDT. */
  symbol: string;
  /** Funding per hour as a fraction (positive: longs pay shorts). */
  perH: number;
  periodH: number;
  /** Open interest in USD. */
  oi: number;
};

type Ticker = {
  exchange_id?: string;
  symbol?: string;
  index_id?: string;
  contract_type?: string;
  funding_rate?: number | null;
  open_interest?: number | null;
  expired_at?: unknown;
};

/** Pure: the largest open perpetual of `sym` on each known exchange, its funding converted to a fraction per hour. */
export function fundingFromTickers(sym: string, tickers: Ticker[]): FundingQuote[] {
  const best = new Map<string, FundingQuote>();
  for (const t of tickers) {
    const ex = FUNDING_EXCHANGES[t.exchange_id ?? ""];
    if (!ex || t.index_id !== sym || t.contract_type !== "perpetual" || t.expired_at) continue;
    const rate = Number(t.funding_rate);
    const oi = Number(t.open_interest);
    if (t.funding_rate == null || !Number.isFinite(rate) || !(oi > 0)) continue;
    const q: FundingQuote = {
      exchange: t.exchange_id!,
      label: ex.label,
      symbol: String(t.symbol),
      perH: rate / 100 / ex.periodH,
      periodH: ex.periodH,
      oi,
    };
    const cur = best.get(q.exchange);
    if (!cur || q.oi > cur.oi) best.set(q.exchange, q);
  }
  return [...best.values()].sort((a, b) => b.oi - a.oi);
}

/** Funding on the big exchanges for each market, from one call to CoinGecko's derivatives tickers. The list is paged
 *  by size, 100 at a time by default, which leaves out smaller ones such as SOL on Hyperliquid: ask for 250. */
export async function coingeckoFunding(syms: string[], fetcher: typeof fetch = fetch): Promise<Record<string, FundingQuote[]>> {
  const tickers = await get<Ticker[]>("/derivatives?per_page=250", fetcher);
  if (!Array.isArray(tickers)) throw new Error("coingecko derivatives: no data");
  return Object.fromEntries(syms.map((s) => [s, fundingFromTickers(s, tickers)]));
}
