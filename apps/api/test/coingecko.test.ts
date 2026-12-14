import { afterEach, describe, expect, it } from "vitest";
import {
  coingeckoFunding,
  coingeckoOn,
  coingeckoPrices,
  coingeckoRows,
  fundingFromTickers,
  MINTS,
  POOLS,
  setCoingecko,
} from "../src/market/coingecko";

type Call = { url: string; headers: Record<string, string> };
const fake = (body: unknown, status = 200) => {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
};

afterEach(() => setCoingecko(undefined));

describe("coingecko", () => {
  it("is off without a key and never calls out", async () => {
    const { f, calls } = fake({});
    expect(coingeckoOn()).toBe(false);
    await expect(coingeckoRows("SOL", 0, 900, 900, f)).rejects.toThrow("off");
    expect(calls).toHaveLength(0);
  });

  it("maps pool OHLCV to [time, low, high, open, close, volume] within the range", async () => {
    setCoingecko("k");
    const { f, calls } = fake({
      data: {
        attributes: {
          ohlcv_list: [
            [1800, 10, 12, 9, 11, 500], // time, open, high, low, close, volume
            [900, 8, 10, 7, 10, 400],
            [0, 5, 6, 4, 5, 300], // before the range
          ],
        },
      },
    });
    const rows = await coingeckoRows("SOL", 900, 1800, 900, f);
    expect(rows).toEqual([
      [1800, 9, 12, 10, 11, 500],
      [900, 7, 10, 8, 10, 400],
    ]);
    const u = new URL(calls[0]!.url);
    expect(u.origin).toBe("https://pro-api.coingecko.com");
    expect(u.pathname).toBe(`/api/v3/onchain/networks/solana/pools/${POOLS.SOL}/ohlcv/minute`);
    expect(u.searchParams.get("aggregate")).toBe("15");
    expect(u.searchParams.get("before_timestamp")).toBe("1800");
    expect(u.searchParams.get("token")).toBe(MINTS.SOL);
    expect(u.searchParams.get("currency")).toBe("usd");
    expect(calls[0]!.headers["x-cg-pro-api-key"]).toBe("k");
  });

  it("uses the Demo API and header for a demo key, and hour/4 for 4h candles", async () => {
    setCoingecko("d", "demo");
    const { f, calls } = fake({ data: { attributes: { ohlcv_list: [[14400, 1, 2, 0.5, 1.5, 9]] } } });
    await coingeckoRows("BTC", 0, 14400, 14400, f);
    const u = new URL(calls[0]!.url);
    expect(u.origin).toBe("https://api.coingecko.com");
    expect(u.pathname.endsWith("/ohlcv/hour")).toBe(true);
    expect(u.searchParams.get("aggregate")).toBe("4");
    expect(calls[0]!.headers["x-cg-demo-api-key"]).toBe("d");
  });

  it("rejects unknown markets, unsupported sizes and errors", async () => {
    setCoingecko("k");
    await expect(coingeckoRows("DOGE", 0, 900, 900, fake({}).f)).rejects.toThrow();
    await expect(coingeckoRows("SOL", 0, 900, 120, fake({}).f)).rejects.toThrow();
    await expect(coingeckoRows("SOL", 0, 900, 900, fake({}, 429).f)).rejects.toThrow("429");
  });

  it("reads onchain token prices by mint, case-insensitively", async () => {
    setCoingecko("k");
    const { f, calls } = fake({
      data: {
        attributes: {
          token_prices: {
            [MINTS.SOL!.toLowerCase()]: "61.1",
            [MINTS.ETH!]: "1449.5",
            [MINTS.BTC!]: "48780.8",
          },
        },
      },
    });
    expect(await coingeckoPrices(f)).toEqual({ SOL: 61.1, ETH: 1449.5, BTC: 48780.8 });
    expect(calls[0]!.url).toContain("/onchain/simple/networks/solana/token_price/");
  });

  it("converts funding to a fraction per hour by each exchange's period, largest market per exchange", () => {
    const t = (exchange_id: string, symbol: string, funding_rate: number | null, open_interest: number, extra = {}) => ({
      exchange_id,
      symbol,
      index_id: "SOL",
      contract_type: "perpetual",
      funding_rate,
      open_interest,
      expired_at: null,
      ...extra,
    });
    const q = fundingFromTickers("SOL", [
      t("binance_futures", "SOLUSDT", 0.008, 600e6), // 0.008% per 8h
      t("binance_futures", "SOLUSDC", -0.02, 50e6), // smaller market on the same exchange: ignored
      t("hyperliquid", "SOL-USD", 0.00125, 300e6), // 0.00125% per 1h
      t("bybit", "SOLUSDT", null, 100e6), // no rate: ignored
      t("okex_swap", "SOL-USDT-250327", 0.01, 90e6, { contract_type: "futures" }), // dated future: ignored
      t("mxc_futures", "SOL_USDT", 0.01, 900e6), // unknown settlement period: ignored
      t("bybit", "ETHUSDT", 0.01, 900e6, { index_id: "ETH" }), // other market
    ]);
    expect(q.map((x) => x.exchange)).toEqual(["binance_futures", "hyperliquid"]);
    expect(q[0]!.perH).toBeCloseTo(0.00001, 12); // 0.008% / 8h = 0.001%/h
    expect(q[1]!.perH).toBeCloseTo(0.0000125, 12);
    expect(q[0]!.symbol).toBe("SOLUSDT");
  });

  it("reads all markets' funding from one derivatives call", async () => {
    setCoingecko("k");
    const { f, calls } = fake([
      { exchange_id: "bybit", symbol: "BTCUSDT", index_id: "BTC", contract_type: "perpetual", funding_rate: 0.008, open_interest: 1e9 },
    ]);
    const all = await coingeckoFunding(["SOL", "BTC"], f);
    expect(calls).toHaveLength(1);
    const u = new URL(calls[0]!.url);
    expect(u.pathname).toBe("/api/v3/derivatives");
    expect(u.searchParams.get("per_page")).toBe("250"); // the default page of 100 misses SOL on Hyperliquid
    expect(all.SOL).toEqual([]);
    expect(all.BTC![0]!.perH).toBeCloseTo(0.00001, 12);
  });
});
