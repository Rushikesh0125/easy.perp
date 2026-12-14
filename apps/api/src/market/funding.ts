/* GET /api/funding/:sym: what holding a perp costs per hour here (Phoenix's live funding) next to the big exchanges
   (CoinGecko derivatives data). Public and cached briefly: the derivatives list is large and changes slowly. */
import { readMarkets } from "@easyperp/phoenix";
import { Hono } from "hono";
import type { Env } from "../env";
import { coingeckoFunding, coingeckoOn, type FundingQuote } from "./coingecko";

const SYMS = ["SOL", "ETH", "BTC"];
const TTL_MS = 60_000;
let memo: { at: number; v: Record<string, FundingQuote[]> } | null = null;

/** Every market's quotes in one CoinGecko call, reused for a minute per isolate. */
async function allQuotes(): Promise<Record<string, FundingQuote[]>> {
  if (memo && Date.now() - memo.at < TTL_MS) return memo.v;
  memo = { at: Date.now(), v: await coingeckoFunding(SYMS) };
  return memo.v;
}

export const funding = new Hono<{ Bindings: Env }>();

funding.get("/funding/:sym", async (c) => {
  const sym = c.req.param("sym").toUpperCase();
  if (!SYMS.includes(sym)) return c.json({ error: "unknown market" }, 400);
  // No CoinGecko key: an empty comparison, which the app hides.
  if (!coingeckoOn()) return c.json({ sym, asOf: new Date().toISOString(), phoenix: null, others: [], source: "none" });
  const [others, phx] = await Promise.all([
    allQuotes(),
    readMarkets(c.env.RPC_URL || "https://api.mainnet-beta.solana.com").catch(() => null),
  ]);
  const here = phx?.find((m) => m.sym === sym);
  return c.json(
    {
      sym,
      asOf: new Date(memo?.at ?? Date.now()).toISOString(),
      phoenix: here && Number.isFinite(here.fundingHourly) ? { perH: here.fundingHourly } : null,
      others: others[sym] ?? [],
      source: "coingecko",
    },
    200,
    { "cache-control": "public, max-age=30" },
  );
});
