import { afterEach, describe, expect, it } from "vitest";
import { coingeckoOn, coingeckoPrices, coingeckoRows, MINTS, POOLS, setCoingecko } from "../src/market/coingecko";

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
});
