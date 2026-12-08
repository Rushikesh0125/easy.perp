# easy.perp: implementation plan

**Progress (2026-11-20):** Phases 1–3 done in simulated mode. Phase 0 is verified by simulation on mainnet (open, TP, SL, close, sponsored fee); a real round trip is waiting for a funded test wallet. Limit orders are not available to third parties, so "wait for dip" is our own watcher. Phase 4 (login, wallet, sponsored gas) and Phase 5 (live orders, watcher, live positions) are built and tested without real signing. Phase 6 is done: live prices and history on the chart, and practice on real past data. a real trade needs Privy keys, a funded wallet and a private RPC.

Hackathon build. The prototype in `prototype/` is the design source of truth (Direction B, dark and light, draw-first).

**Stack:** pnpm + Turborepo, Vite + React web app on Cloudflare, Hono API on Workers, D1 / KV / Durable Objects / Queues / R2 / AI Gateway, Privy headless behind our own UI, @solana/kit, Jupiter Perps (JLP markets: SOL, ETH, BTC), Anthropic API.

**Order of work:** we tackle the riskiest part first (talking to Jupiter with no SDK). Then everything else gets a **simulated mode** that always works before the live mode is wired in. That way a demo exists at the end of every phase.

---

## Architecture

```
apps/web (Vite + React, PWA)  ──HTTPS/WS──▶  apps/api (Hono Worker)
   │  Privy headless (Google → embedded Solana wallet)    ├─ D1: users, predictions, orders, positions, receipts, practice
   │  draws, previews, signs txs                          ├─ KV: quote / pool-state cache
   │                                                      ├─ DO MarketFeed (1 per market): oracle prices → WS fan-out, candles
   │                                                      ├─ DO PositionWatch (1 per position): state machine + alarms
   │                                                      ├─ Queue orders: submit → confirm → keeper fill tracking
   │                                                      ├─ R2: candle archive for practice replays
   │                                                      ├─ AI Gateway → Anthropic (explanations only)
   │                                                      └─ fee-payer co-signer (sponsored gas)
   └──────────── shared: packages/core (math), packages/tokens, packages/jupiter (venue adapter)
                                     │
                              Solana mainnet → Jupiter Perps program (request tx → keeper executes)
```

**Repo layout**
```
easy.perp/
  apps/web/            Vite + React + TanStack Query + Zustand
  apps/api/            Hono Worker, DOs, queue consumer, wrangler.toml, migrations/
  packages/core/       sizing, fees, borrow, forced-close, signals, receipts (pure TS + vitest)
  packages/tokens/     tokens.css + TS export (from prototype/tokens.css)
  packages/jupiter/    VenueAdapter impl: IDL client, PDAs, tx builders, account decoders
  scripts/spike/       Phase 0 scripts
  prototype/  concepts/  (kept as reference)
```

---

## Phase 0: Jupiter spike (de-risk) ⚠️ do first
**Goal:** prove we can open, protect and close a real $10 position from our own code.

- [x] Get the Perps Anchor IDL (community repo `julianfssen/jupiter-perps-anchor-idl-parsing`). Confirm the program ID against a live transaction on a Solana explorer.
- [x] Generate a @solana/kit client from the IDL with Codama. Fall back to `@coral-xyz/anchor` with web3.js v1 if Codama struggles.
- [x] Decode the Pool, Custody, Position and PositionRequest accounts. Print the live fees, borrow rate, utilization and oracle price for SOL, ETH and BTC.
- [~] Script: open a SOL long with $10 USDC collateral (market request). Wait for the keeper to execute and read back the Position. Built and simulated on mainnet; the real round trip is `live --send`, run by a person.
- [x] TP and SL: simulated OK (trigger decrease requests). Limit orders need a Jupiter keeper co-sign, so third parties can't create them. "Wait for dip" becomes our own watcher.
- [~] Script: close the position and record the realized PnL, fees and borrow. These are the fields our receipt needs. Built and simulated on mainnet; the real round trip is `live --send`, run by a person.
- [x] Test a separate fee payer (sponsor) signing next to the owner.

**Findings:** see `packages/jupiter/NOTES.md`.

**Done when:** all scripts run against mainnet with a hot test wallet holding about $40 USDC + 0.05 SOL. Findings (accounts, timings, quirks) go in `packages/jupiter/NOTES.md`.
**If blocked:** read Jupiter's own transactions on an explorer to work out the instruction layout. Last resort: live mode for one market only.

## Phase 1: Monorepo and platform scaffold
- [x] pnpm workspace, Turborepo, TS strict, Biome (lint and format), vitest.
- [ ] Still open from Phase 1: GitHub Actions, real D1 id + `wrangler deploy`.
- [x] `apps/api`: Hono, `wrangler.toml` with D1, KV, DO, Queue, R2 and AI Gateway bindings. `.dev.vars` holds `ANTHROPIC_API_KEY`, `PRIVY_APP_ID/SECRET`, `RPC_URL`, `FEE_PAYER_KEY`.
- [x] `apps/web`: Vite + React, static assets served by the same Worker (or a second Worker).
- [x] D1 migration v1 (schema below), applied locally.

**Done when:** `pnpm dev` runs web and api locally, and a deployed hello-world is reachable on `*.workers.dev`.

## Phase 2: `packages/core` (port the math)
- [x] Port `prototype/model.js` to typed modules: `size.ts`, `fees.ts`, `liq.ts`, `signals.ts`, `receipt.ts`, `format.ts`.
- [x] **Jupiter fee model:** 0.06% open and close, linear and additive price impact capped at the max fee, an hourly borrow fee on size (always a cost), no funding.
- [x] Inputs take a `VenueParams` object (fees, borrow rate, utilization, max leverage, min collateral $10). Simulated mode uses fixtures; live mode reads the pool.
- [x] Rules: min $10 collateral, max 6 positions (one per market and side), long collateral is the asset itself, short collateral is USDC.
- [x] Rename "Funding" to "Borrow" in the copy. "Book fills this size" becomes "Pool has room".
- [x] Tests: sizing, the dip-conflict fixes, forced-close price, receipt reconciliation (price result − fees − borrow = net, exactly), and golden cases matching the prototype's practice numbers.

**Done when:** 100% of the core functions are unit tested, and the prototype numbers are reproduced under the old fee model.

## Phase 3: Web app in simulated mode (port the prototype)
- [x] Tokens, theme toggle (dark default, `ep.mode`), container-query layouts (desktop, 390 and 360).
- [x] Chart component: drawing, ghost invite, conflict band, price map, fog and reveal for practice.
- [x] Screens: Trade (draw first, quick pick as secondary), Preview tiles, Confirm modal and order states, Positions, Receipt, Practice, Account.
- [x] Order and position state lives in Zustand, behind a `TradingClient` interface with a `SimClient` implementation (today's prototype engine).
- [x] PWA manifest and install prompt.

**Done when:** the full prototype journey works in React in simulated mode, on desktop and phone.

## Phase 4: Login, wallet and gas
- [x] Our own sign-in UI → Privy headless Google OAuth (`useLoginWithOAuth`) → embedded Solana wallet. Privy's `createOnLogin` doesn't run for headless logins, so we call `createWallet()` ourselves after sign-in. Onboarding resumes after the Google redirect. *Built and type-checked; not yet run against a real Privy app (needs `VITE_PRIVY_APP_ID`).*
- [x] Optional outside wallet through Wallet Standard (Phantom, Solflare, Backpack…), behind `EXTERNAL_WALLETS=1` (off by default), built 2026-12-02. Sign in with Google as usual, then Account → "Use <wallet>" signs `walletLinkMessage` (core). `PUT /api/me/wallet` checks the Ed25519 signature (10-minute window), refuses while any position or order is open, and makes it `users.wallet`, so trades are built for it and `relay()` only takes its signature. `DELETE /api/me/wallet` goes back to the Google wallet (migration 0014 keeps `embedded_wallet`). Wallet discovery is the Wallet Standard event protocol, with no extra packages (`apps/web/src/lib/extWallet.ts`). 3 API tests. *Not yet tried with a real wallet extension.*
- [x] Wallet vs trading balance: real SOL and USDC balances via `GET /api/balances` (RPC key stays server-side), deposit QR (`solana:` URI with the USDC mint), key export through Privy. Trades stay on demo funds until Phase 5.
- [x] API auth: Privy access tokens verified in the Worker with `jose` (ES256, issuer `privy.io`, audience = app id, dashboard verification key). `POST /api/me` binds one wallet per user in D1, only after Privy's server API confirms it is that user's embedded Solana wallet (needs `PRIVY_APP_SECRET`; fails closed), and a wallet can belong to one account only (unique index, migration 0006).
- [x] Exits can't get stuck (security review F2, 2026-11-29): trades are built only from prices fetched in the last 10 s (Jupiter → Coinbase → Binance; never the stale fallback, `apps/api/src/live/prices.ts`). Closes accept 2% from the current price, then 4%, then 7% on retries. If Jupiter's keeper refuses a close, the watcher sees the request gone with the position still open, puts it back to "open" and tells the user to close again (migration 0007).
- [x] Fee payer: the Worker co-signs ONLY transactions it built itself, inside `relay()` (exact message-hash match), and only if they pass the policy (`apps/api/src/sponsor.ts`). The old open `GET/POST /api/sponsor` co-sign route was removed (security review F1, 2026-11-29). Budget: per user per hour and a global per-day cap, reserved atomically in one SQL statement (`apps/api/src/limits.ts`), so parallel requests can't overshoot. The sponsor appears in no instruction, only allowlisted programs run, SOL transfers come only from the user, the signed-in wallet signed, there are no extra signers or lookup tables, compute price and limit are capped, and there's a per-user hourly limit. It's then simulated with signature checks and sent. 13 tests cover the policy and token checks.
- [ ] Session signers for server-side closes (timed exit, "wait for dip"). Researched: dashboard key quorum (P-256), `useSigners().addSigners({ address, signers: [{ signerId, policyIds }] })`, then the server signs via `POST https://api.privy.io/v1/wallets/<id>/rpc` with an authorization signature. Not built yet; needs the key quorum created in the dashboard.
- [ ] End-to-end check with a real Privy app: sign in → wallet created → `/me` → balances → a sponsored transaction (the first real one belongs to Phase 5).

**Done when:** a new user goes from Google sign-in to a funded wallet without touching SOL.

## Phase 5: Live trading (`JupiterClient`)
- [x] Trade builders (`packages/jupiter/src/trade.ts`): open (all paid in USDC; longs swap USDC into the asset inside the request, with a minimum-out from a Jupiter swap quote), protect (take-profit and stop-loss in one transaction), close, position reads. **Simulated on mainnet: 14/14** (long and short on SOL, ETH and BTC; protect and close on real positions). `pnpm --filter @easyperp/jupiter simulate:trades`.
- [x] API (`apps/api/src/live/`):
  - `POST /orders` validates (min $10, max $1000, 1.1–100×, stop and target on the right side of the live price, exit inside forced close), builds the Jupiter request and returns the unsigned transaction. It stores the message hash and is idempotent per `EP-xxxx` key.
  - `POST /orders/:id/submit` relays the wallet-signed transaction only if its message hash matches the one we built. The sponsor policy and fee-payer signature apply when sponsorship is on.
  - `GET /orders/:id`, `GET /positions` (with a live mark price), `POST /positions/:id/protect|close` plus `/submit`, and `GET /prices`.
- [x] `OrderWatch` Durable Object (alarms, instead of Queues): submitted → waiting (keeper) → filled or failed. It then watches the position until it closes and writes a receipt (net from Jupiter's realised PnL; price result and fees are estimated, with borrow and impact implied). State machines in `flow.ts`, unit-tested.
- [x] Web live mode (Account → Execution venue → live, only after Google sign-in). Two wallet approvals: the trade, then its exit and target. The order modal follows the server. Live Positions shows the mark price, net now, "Set them" if exit and target are missing, close, and receipts with a Solscan link.
- [x] Tests: 38 API tests (validation, state machines, sponsor policy, auth). Local end-to-end on a test Worker with a throwaway auth key, as a real funded mainnet wallet (read-only): **11/11**, including the prepared transaction simulating on mainnet and refusal of stale, tampered and unsigned transactions. `apps/api/scripts/e2e-prepare.ts`.
- [x] Signed trades on a local mainnet fork (2026-12-02): `pnpm --filter @easyperp/api e2e:trade`, **25/25**. Real Jupiter program, real API and watcher, sponsored fees, a fresh trader wallet each run; only the keeper is simulated. Covers open (long in USDC), exit and target, a refused close and its retry, the receipt, and an order that never fills. Steps in `onchain/README.md` → "Trading on a mainnet fork".
- [ ] **A real signed trade on mainnet** (needs Privy keys + a funded wallet). Not run.
- [ ] "Wait for dip": the `PositionWatch` watcher submits a market open when the oracle reaches the dip. Needs session signers (Phase 4). The API currently refuses dip entries in live mode.
- [ ] Timed exit without the user: today the watcher flags `needs: close` and the app asks the user to sign. Automatic close needs session signers.
- [x] Exact receipt split (2026-12-02): the watcher reads the position's latest transactions and decodes Jupiter's own `DecreasePositionEvent` / `InstantDecreasePositionEvent` / `LiquidateFullPositionEvent` from the self-CPI inner instructions (`packages/jupiter/src/events.ts`; only instructions to the perps program count, so events can't be forged). Exit price, price result, borrow, payout and the tx signature come from the event; liquidations are labelled "Forced close". Falls back to the old estimate if the event can't be read. 3 decoder tests; `apps/api/scripts/probe-close-events.ts` decodes real mainnet closes (checked: BTC, ETH and small SOL-size closes decode with fees that add up).
- [x] Live prices on the chart (Phase 6), so live orders are placed at the drawn prices.

**Found:** the public mainnet RPC returns **403 to requests from Workers**, so a private `RPC_URL` is required for the API (the test used publicnode).

**Done when:** draw → confirm → a live $10 SOL position with TP and SL → closed (manual and timed) → the receipt matches the chain.

## Phase 6: Market data and practice replays
- [x] Live prices: the `MarketFeed` Durable Object (one instance) polls Jupiter's price API every 2s, **only while someone is connected**, and pushes ticks over hibernating WebSockets (`GET /api/stream`). Prices are read by token mint, with no RPC, because the public RPC blocks Workers.
- [x] History: `GET /api/candles/:sym` returns the last 24h of 15-minute closes from **Coinbase's public candles API** (Pyth Benchmarks' TradingView endpoint now returns 404), cached at the edge for 60s.
- [x] Chart on live data: the last 12h of real history, the live price ticking at Now, the real local clock, the real 24h change, and a **4h volatility computed from the candles** (so sizing reacts to the real market). It falls back to the simulated markets if the API is unreachable. `#shot=` screenshots keep the simulated data.
- [x] Live orders no longer rescale: the chart price is the live price.
- [x] Practice on **real history**: `pnpm --filter @easyperp/core scenarios` scans 30 days of 15-minute candles for SOL, ETH and BTC and picks the clearest non-overlapping example of each pattern. Current set: SOL dip-then-rally (Oct 29), ETH fake breakout (Nov 20), ETH steady climb (Nov 4), SOL sell-off (Nov 5). Stored as `packages/core/src/scenarios.real.json` (static JSON instead of R2: it's small and versioned with the code). The chart clock shows the scenario's own time.
- [x] Tests: candle parsing, history, change and volatility helpers; the real scenarios load and play. Core 28, API 38.
- [ ] Optional: archive candles to R2 for longer replays and a larger scenario library.

**Done when:** the chart shows live prices on all 3 markets, and practice runs on real past data. ✓

## Phase 7: AI explanations
- [x] `POST /api/explain`: the server rebuilds the trade with core math from **live** market data (Phase 6), turns it into a fixed set of facts (`apps/api/src/ai/facts.ts`), and asks Claude to word 3–5 signal tiles and one summary line as **structured JSON** (`output_config.format`, strict schema).
- [x] Model: `claude-opus-5-5` at `effort: "low"` (thinking is always on for this model), configurable with `AI_MODEL`. Server-side refusal fallback is on (`fallbacks: "default"`). Official `@anthropic-ai/sdk` in the Worker, 12s timeout, 1 retry, optional `AI_GATEWAY_URL` for Cloudflare AI Gateway.
- [x] Validator: every number in a label, tip or summary must be one of the facts (allowing display rounding). Lines that fail are dropped, and with fewer than 2 valid signals the app uses the rule-based `signals()`. Same on no key, refusal, timeout or unreadable output.
- [x] Cost guards: answers are cached for 10 minutes per identical facts (edge cache), and uncached calls are capped per IP per hour (`AI_HOURLY_LIMIT`, D1 `ai_calls`). The web asks once the drawing has settled (700ms debounce), cancels stale requests and remembers answers.
- [x] UI stays visual-first: the same tiles and balance bar. An "AI" chip appears when Claude's wording is used; its tooltip is the summary.
- [x] Tests: 11 (facts, number check, dropping invented numbers, malformed output, every fallback path). API total 49.
- [x] **Trade coach** (2026-12-02): `POST /api/coach` and the Coach panel in the preview. Core (`packages/core/src/coach.ts`) reads the drawn line (move vs the typical move, 12h high/low, 4h trend, a dip through the exit) and builds the same trade set up other ways (wait for the dip, exit below the dip, more room, lower leverage, take half early), compared on gain, loss, reward/risk and collateral with leader tags. Use this applies one change, with undo. Claude rewords the notes and trade-offs; any line with a number that is not a fact falls back to the rule text. Tests: core 8, API 4.
- [ ] **Live call against Claude**: needs `ANTHROPIC_API_KEY` in `apps/api/.dev.vars`. Not run yet.
- [ ] Measure latency and quality on real drawings. If Opus at low effort is too slow or costly, try `AI_MODEL=claude-haiku-5-5`.
- Note: the system prompt is shorter than the minimum cacheable prefix, so prompt caching won't kick in until it grows.

**Done when:** signals load in under 1.5s, and a bad AI number never reaches the UI. (The second part is enforced and tested; the first needs the key to measure.)

## Phase 8: Hardening and demo
- [x] Error states (2026-12-08), all in plain words with no protocol terms: slow fill keeps watching instead of failing at 2 min (Positions shows "Opening"; the money opens or goes back on its own), stale Jupiter price feed pauses new opens (feed age read on chain, > 60s), pool busy from 80% warns and past 95% / Jupiter's caps blocks with the size that fits (`GET /api/status`), $10 minimum, price-moved cancel, network and server failures.
- [ ] PostHog: draw vs quick-pick rate, funnel. Sentry for errors.
- [ ] Demo script (3 minutes): draw → conflict → fix → live trade → position → receipt → practice replay.
- [ ] Seed the demo wallet and pre-warm caches. Record a backup video.

## Funding vault, Phase 1 (Jupiter only, verifiable on chain) — built 2026-12-01, not deployed
Design: `reports/Solana funding vault security design.md`. Details: `onchain/README.md`.
- [x] Program `onchain/programs/funding_vault` (Anchor 0.32.1): staking with a 7-day min-of-two-values cooldown, app fee escrow + refund, coverage register/checkpoint/settle from Jupiter's own accounts, caps, daily payout cap, loss breaker, bounded governance, pause ≤ 72h.
- [x] Jupiter maths pinned on mainnet: scale 1e9, account offsets, shorts accrue on the USDC collateral custody (`packages/jupiter/scripts/probe-*.ts`, fixtures in `onchain/fixtures`).
- [x] Tests: 11 host + 11 LiteSVM integration (real Jupiter accounts) in Rust; vault client 3; sponsor policy with the vault fee.
- [x] `packages/vault`: Codama client + explicit builders. API: fee in opens, trader checkpoint in closes, crank in OrderWatch (register, settle, refund), migration 0008. Off until `VAULT_ENABLED=1`.
- [x] End to end on a local mainnet fork (Surfpool): real Jupiter program, vault deployed, real API + crank with `VAULT_ENABLED=1`, simulated keeper/interest/time. 23/23 checks on a fresh fork; the crank times the 24h settlement on the chain clock (`pnpm --filter @easyperp/api e2e:vault`, steps in `onchain/README.md`).
- [ ] Real program keypair, Squads multisigs with a ≥ 8-day time lock, audit, verified build, bounty, monitoring, then deploy + `initialize` + `set_market` ×3.
- [x] Web: the confirmation sheet shows the easy.perp fee and "Borrow fee, first 24h: Paid back" (from `GET /api/vault`); live positions show a coverage chip (time left, paying back, amount paid back, or why not covered); receipts show the refund. Migration 0009 (`cov_paid`).
- [x] Earn (Predict was removed on 2026-12-02 to focus on perps): stake USDC in the vault, yield estimate from the share price over the last 7 days (hourly snapshots, migration 0010), your stake and share, 7-day withdrawal tracker showing value at request vs now (you get the lower), vault status (reserved, paid today vs cap, room left), how it earns, risks. Live mode: `GET /api/vault/stats` (public), `GET /api/vault/me`, `POST /api/vault/tx` builds deposit/request/cancel/complete for the user's wallet to sign, `POST /api/vault/tx/:id/submit` relays it only if it matches the prepared message hash. Demo mode simulates the vault (11.2%/yr, the stress test's "Balanced" median) on the demo balance. Fork check: `pnpm --filter @easyperp/api e2e:earn` (8/8).

---

## Data model (D1 v1)
| table | key fields |
|---|---|
| users | id, privy_id, wallet, created_at, mode_pref |
| predictions | id, user_id, market, path_json, horizon_h, dir, created_at |
| orders | id, idem_key (unique), prediction_id, kind (open/limit/tpsl/close), state, request_pda, tx_sig, error, created_at |
| positions | id, user_id, market, side, position_pda, entry, size_usd, collateral, sl, tp, timed_exit_at, state |
| receipts | id, position_id, exit, reason, price_result, fees, borrow, net, returned, est_net, diff |
| practice_runs | id, user_id, scenario_id, variant, net, streak |

## Cut lines (if time runs short, drop from the bottom)
1. Must: Phases 0–3 and 5, with SOL only in live mode.
2. Should: Phase 4 sponsored gas, Phase 6 live feed.
3. Nice: Phase 7 AI (rule-based signals already exist), session-signer timed exits, ETH and BTC live, PWA install, analytics.

## Open questions
- Hackathon deadline and judging criteria. This decides how much of "Should" and "Nice" we attempt.
- Privy app credentials, plus the Anthropic key in `.dev.vars` (never in chat or the repo).
- RPC provider (Helius or Triton free tier) and who funds the demo and fee-payer wallets.

## Crowd (social), built 2026-12-01 → 2026-12-02
- [x] **Ideas feed** (`apps/web/src/screens/Crowd.tsx`, `lib/crowd.ts`): drawn trades shown as a shape relative to the price when posted, the drawing against the real price since, "% to target", and a "taken by" count. **Take this trade** copies the shape onto your Trade chart from now at today's price. Your risk, exit and leverage stay yours, and nothing trades until you confirm. **Post to Crowd** sits in the Trade preview.
- [x] **Leaderboard**: ranked by return on risk (total net ÷ total collateral), at least 3 closed trades, weekly (Monday 00:00 UTC) and all time. **Live** board from real receipts on the server; **Demo** board from the simulated crowd plus your demo trades this session.
- [x] **Backend** (`apps/api/src/social.ts`, migration 0011): pseudonymous handles generated from a hash of the user id (`users.handle`), `ideas` and `idea_takes`. Public `GET /api/social/ideas` and `GET /api/social/leaderboard?scope=week|all` (with your flags and row when signed in). Signed in: `GET /api/social/me`, `POST /api/social/ideas` (shape checked by core's `checkIdeaShape`; the posted price comes from the server's live price, never the client; max `SOCIAL_HOURLY_LIMIT` posts per user per hour, default 10, enforced in one SQL statement), `POST /api/social/ideas/:id/take` (once per user, not your own).
- [x] Web: real ideas first, then the simulated crowd (tagged "Simulated"); with no server everything falls back to the simulated crowd. Posts and takes go to the server only when signed in with Privy; demo sign-in stays local.
- [x] Tests: core 16 (shapes, week, handles), API 11 (real SQLite from the migrations: handles, cap under parallel posts, takes, ranking, windows). End to end on a local Worker: `pnpm --filter @easyperp/api e2e:social` (needs the `api-e2e` Worker on :8788): **16/16**.
- [x] Live leaderboard rows link to Solscan; choose your own handle once a day (`PUT /api/social/handle`, unique, reserved names refused); report an idea (hidden for you at once, for everyone after 3 reports) and delete your own (migration 0012).
- [x] **XP, levels and badges** (`packages/core/src/progress.ts`, `apps/web/src/lib/xp.ts`): a pure reducer over events (open, close, practice, post, take, taken, daily), 7 levels, 10 badges, toasts on level-ups and badges. Stored per browser (`ep.progress`).
- [x] **Share cards** (`apps/web/src/lib/share.ts`): a 1200×630 PNG of the drawing against the real price, from receipts, live receipts and your own ideas. Uses the share sheet when the device has one, otherwise downloads.
- [x] **Daily Chart** (`packages/core/src/daily.ts`, `apps/api/src/daily.ts`, `apps/web/src/screens/Daily.tsx`, migration 0013): one free contest a day. Draw SOL from 12:00 to 16:00 UTC relative to the 12:00 price, and redraw until it locks. Scored on 15-minute Coinbase closes the server reads itself (accuracy = 100 / (1 + mean miss / 0.5%)). Settled lazily on the first request after 16:05 UTC, once only. Shows the real path live while it plays out, then results and the top 10. XP for playing, a bonus for the podium. Tests: core 11, API 5.
