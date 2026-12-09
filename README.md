# easy.perp

**Draw your trade. We handle the rest.** easy.perp turns a line you draw on a price chart into a real perpetual
futures position on Solana. The trade is sized from what you are willing to lose, the forced-close price is always on
screen, every cost is shown in dollars before you sign, and funding is compared with the big exchanges.

- **Live app (test network, test money):** https://easyperp-fork.jadhav-rushikesh-ggl.workers.dev
- **Demo video (3 min):** [link]

![Draw-to-trade: a line drawn on the SOL chart becomes a long with a target, an exit, a forced-close price and a $100 stake that wins or loses $13](docs/img/draw-to-trade.png)

## What it does

1. **Draw.** Sketch where the price goes from the Now line. The end of the line is the target and the time; a dip you
   draw first becomes an entry at that low, and the exit sits below it.
2. **Size.** The position is sized so that hitting the exit costs about what you chose to risk, with the venue's fees,
   price impact and funding or borrow already included. Leverage changes the collateral, never the loss.
3. **Check.** Win at target, loss at exit, costs and the forced-close price, in dollars. A funding check shows what
   holding the trade costs here next to Binance, Bybit, OKX and Hyperliquid. Claude explains the trade in plain words,
   and any line with a number our code didn't compute is dropped.
4. **Sign.** Your Solana wallet signs; the order goes to Phoenix Perps or Jupiter Perps.

| Funding check | Open position |
|---|---|
| ![Funding check in the trade panel: a long of $1,000 held for a day pays $0.30 on Phoenix and earns $0.14 at the middle of Binance, OKX and Bybit, with each rate per hour](docs/img/funding-check.png) | ![An open long SOL position with its target, entry, exit and forced-close price on one bar, $100 committed and costs paid so far](docs/img/position.png) |

## How CoinGecko API is used

CoinGecko data drives the chart, the backup price feed and the funding check. All calls are server-side
([apps/api/src/market/coingecko.ts](apps/api/src/market/coingecko.ts)), cached, and switched on by `COINGECKO_API_KEY`.

| What | Endpoint | Where it shows |
|---|---|---|
| Price history (1m to 1d candles) for SOL, ETH and BTC, from the deepest Solana DEX pool of each (Orca SOL/USDC, WETH/SOL, WBTC/SOL), priced in USD for the market's token | `GET /onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | The trade chart, the AI trade reads, indicator readings and the Daily Chart contest's scoring |
| Onchain USD prices of the market tokens (the mints the perps venues use) | `GET /onchain/simple/networks/solana/token_price/{mints}` | Backup live price after Jupiter's price API |
| Funding rates and open interest on Binance, Bybit, OKX and Hyperliquid | `GET /derivatives` | The funding check (`GET /api/funding/:sym`) |

Getting the numbers right:
- CoinGecko reports each exchange's `funding_rate` in percent per settlement period, without the period. We only use
  exchanges whose period is known (8 hours on Binance, Bybit and OKX; 1 hour on Hyperliquid) and convert every rate
  to per hour before comparing. For each exchange we use its largest perpetual for that market.
- Pools are picked by hand: the top pool by liquidity for a token can be an unrelated token paired with SOL.
- Without a key, or if CoinGecko fails, charts fall back to Coinbase and the funding check is hidden. Nothing shows a
  stale or made-up number.
- CoinGecko is credited wherever its data appears: under the chart and in the funding check.

## How Solana is used

- **Trading on Solana perps venues.** Orders go to **Phoenix Perps** (order book, via `@ellipsis-labs/rise`) or
  **Jupiter Perps** (pool, through our own client generated from its Anchor IDL). The server builds and simulates each
  transaction and only relays a signed transaction whose message hash matches what it built.
- **Wallets.** Google sign-in creates a Solana embedded wallet (Privy); users can also link a Wallet Standard wallet
  by signing a message. A sponsored fee payer covers network fees.
- **Dip entries.** "Enter at the dip" is pre-signed on a durable nonce and sent by our watcher when the price arrives.
- **Funding vault.** An Anchor program ([onchain/programs/funding_vault](onchain/programs/funding_vault)) escrows a
  2 bps fee inside the trade's own transaction and, after 24 hours, reads the exchange's position accounts on chain to
  pay back the borrow fee. 23 end-to-end checks pass against Jupiter's real program on a mainnet fork. Not deployed
  to mainnet yet.
- **Onchain market data.** Charts use Solana DEX pool OHLCV from CoinGecko's onchain API.
- **Test network.** The live app runs against a Surfpool fork of Solana mainnet, so judges can sign in and trade
  with test money against the real programs.

## Built during the hackathon

The whole project was built from 2 December 2026 (first commit). For Long Tail specifically, from 9 December: the
CoinGecko data layer (charts and prices), the funding check, and the AI text check that drops field names.

## Run it

Requirements: Node 22+ and pnpm 11 (`corepack enable` picks the version in package.json).

```bash
pnpm install
cp apps/api/.dev.vars.example apps/api/.dev.vars    # every key is optional: see the table below
cp apps/web/.env.example apps/web/.env.local        # VITE_PRIVY_APP_ID empty = simulated sign-in
pnpm --filter @easyperp/api db:migrate:local
pnpm --filter @easyperp/web build                   # the API serves the built app
pnpm --filter @easyperp/api dev                     # http://127.0.0.1:8787
pnpm --filter @easyperp/web dev                     # http://127.0.0.1:5173 (proxies /api to :8787)
```

Keys in `apps/api/.dev.vars` (never commit it; `.dev.vars.example` lists them all):

| Key | Needed for |
|---|---|
| `COINGECKO_API_KEY` | CoinGecko candles, prices and the funding check. `COINGECKO_PLAN=demo` for a free Demo key; default is the Pro API |
| `RPC_URL` | Any live trading (a private Solana RPC; the public one refuses Workers) |
| `PRIVY_APP_ID`, `PRIVY_VERIFICATION_KEY`, `PRIVY_APP_SECRET` | Real Google sign-in and embedded wallets |
| `FEE_PAYER_KEY` | Sponsored network fees |
| `ANTHROPIC_API_KEY` | Claude's trade explanations (without it, rule-based signals are shown) |

With no keys at all, the app runs in demo mode with simulated trading and Coinbase charts.

Tests: `pnpm test` (300+ tests: trade math, API including the CoinGecko and funding code, and the vault client),
`pnpm typecheck`, `pnpm lint`.

## Layout

```
apps/web          Vite + React app: draw-to-trade, positions, practice, crowd, earn
apps/api          Hono on Cloudflare Workers: API, Durable Objects (price stream, order watchers), D1
packages/core     Trade math: sizing, venue fees, funding and borrow, forced close, signals, receipts. Unit-tested
packages/phoenix  Phoenix Perps client
packages/jupiter  Jupiter Perps client from the Anchor IDL (see its NOTES.md)
packages/vault    Funding vault client
onchain/          Funding vault Anchor program and LiteSVM tests
```

Open the web app with `#shot=` to jump to a state, for example `#shot=drawn`, `#shot=pos` or `#shot=receipt`.
