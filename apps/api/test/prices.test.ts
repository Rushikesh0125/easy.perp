import { describe, expect, it } from "vitest";
import { createPriceBook, type Prices, PriceUnavailable, TRADE_MAX_AGE_MS } from "../src/live/prices";

const P: Prices = { SOL: 70, ETH: 3000, BTC: 90000 };
const noFetch = (async () => {
  throw new Error("unused");
}) as unknown as typeof fetch;
/** A source that returns the given values in turn (or throws when the value is an Error). */
const scripted = (...vals: (Prices | Partial<Prices> | Error)[]) => {
  let i = 0;
  return async () => {
    const v = vals[Math.min(i++, vals.length - 1)]!;
    if (v instanceof Error) throw v;
    return v as Prices;
  };
};

describe("price book", () => {
  it("falls through sources in order and skips ones with missing or zero prices", async () => {
    const book = createPriceBook(noFetch, () => 0, [scripted({ SOL: 0, ETH: 1, BTC: 1 }), scripted(new Error("down")), scripted(P)]);
    expect(await book.trade()).toEqual(P);
  });

  it("never uses a stale price for trades, even though display keeps showing it", async () => {
    let t = 0;
    const book = createPriceBook(noFetch, () => t, [scripted(P, new Error("down"))]);
    expect(await book.get()).toEqual(P); // fresh at t=0
    t = TRADE_MAX_AGE_MS + 5000; // every source is down from now on
    expect(await book.get()).toEqual(P); // display falls back to the last good value
    await expect(book.trade()).rejects.toBeInstanceOf(PriceUnavailable);
  });

  it("refetches for trades instead of reusing a cached display price", async () => {
    let t = 0;
    const fresh = { SOL: 71, ETH: 3001, BTC: 90001 };
    const book = createPriceBook(noFetch, () => t, [scripted(P, fresh)]);
    await book.get();
    t = 5000; // inside the trade window but past the short display reuse
    expect(await book.trade()).toEqual(fresh);
  });

  it("reports unavailable when no source ever worked", async () => {
    const book = createPriceBook(noFetch, () => 0, [scripted(new Error("a")), scripted({ SOL: Number.NaN, ETH: 1, BTC: 1 })]);
    await expect(book.get()).rejects.toBeInstanceOf(PriceUnavailable);
    await expect(book.trade()).rejects.toBeInstanceOf(PriceUnavailable);
  });
});
