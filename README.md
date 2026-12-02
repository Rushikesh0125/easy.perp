# easy.perp

Draw your trade on the chart, get a perpetual position you can understand. Hackathon build on Solana (Jupiter Perps) and Cloudflare. See [PLAN.md](PLAN.md) for the phased plan.

## Layout
```
apps/web        Vite + React app (Direction B, dark/light, draw-first). Simulated trading for now.
apps/api        Hono on Cloudflare Workers. Serves /api/* and the built web app as static assets. D1 schema in migrations/.
packages/core   Trade math: sizing, Jupiter fees + hourly borrow, forced close, signals, receipts, practice. Unit-tested.
packages/tokens Design tokens (tokens.css + TS export).
prototype/      Original HTML prototype (reference only). concepts/ holds the direction boards.
```

## Run
```bash
pnpm install
pnpm --filter @easyperp/web dev       # http://127.0.0.1:5173 (proxies /api to :8787)
pnpm --filter @easyperp/api dev       # http://127.0.0.1:8787 (needs apps/web/dist: pnpm --filter @easyperp/web build)
pnpm --filter @easyperp/api db:migrate:local
pnpm test                             # core unit tests
pnpm typecheck
pnpm lint
```

Secrets go in `apps/api/.dev.vars` (copy `.dev.vars.example`); never commit them. To turn on real Google sign-in, set `VITE_PRIVY_APP_ID` in `apps/web/.env.local` (see `.env.example`) plus `PRIVY_APP_ID` and `PRIVY_VERIFICATION_KEY` for the API. Without them, sign-in is simulated.

`packages/jupiter` holds the Jupiter Perps client and Phase 0 scripts (see its NOTES.md).

## QA states
Open the web app with `#shot=` to jump to a state, for example `#shot=drawn`, `#shot=phone,drawn,sheet`, `#shot=light,drawn,sigs`, `#shot=pos`, `#shot=receipt`, `#shot=pracdone`, `#shot=onb2`, `#shot=phone360,updown`. Add a query string (`/?r=1#shot=…`) to force a reload.

## Status
- Phases 1–3 done: monorepo, Worker + D1 schema, core math on Jupiter's fee model, full UI ported to React with simulated trading.
- Phase 0: Jupiter verified by mainnet simulation. Phase 4: Privy headless login, embedded wallet, balances, deposit QR and the sponsored-fee endpoint are built; they need Privy credentials to run for real.
- Phase 5: live trading on Jupiter (orders, watcher, live positions) is built; Account → Execution venue → live switches it on after Google sign-in. Tested by mainnet simulation and a local end-to-end run without signing. A real trade needs Privy keys, a funded wallet and a private `RPC_URL`.
- Phase 6: the chart uses live Jupiter prices (WebSocket) and real 15-minute history (Coinbase). Practice replays real episodes from the last 30 days; rebuild them with `pnpm --filter @easyperp/core scenarios`.
- Phase 7: Claude words the preview's signal tiles from facts the server computes. Every number is checked against those facts, and the rule-based signals are the fallback. Set `ANTHROPIC_API_KEY` in `apps/api/.dev.vars` to turn it on.
- Next: Phase 8 hardening and demo.
- Simulated numbers now use Jupiter's model (0.06% open/close, price impact, hourly borrow on both sides, $10 minimum collateral), so they differ from the original prototype. Tests also check the legacy model reproduces the prototype exactly.
