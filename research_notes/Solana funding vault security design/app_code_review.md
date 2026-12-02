# easy.perp current code: fund-flow security review (manual, Nov 29 2026)

Scope: apps/api (Cloudflare Worker, Hono), packages/jupiter trade builders. Focus: anything that signs, co-signs, relays or prices
transactions that move user funds, and the sponsor (fee-payer) wallet. Repo has no commits yet; reviewed the working tree.

## How funds move today
- Users sign with their own Privy embedded Solana wallet (non-custodial). The server never holds user keys.
- Trades: server builds the Jupiter Perps instruction set (`POST /api/orders`, `/positions/:id/{protect|close}`), stores the
  SHA-256 of the message bytes (`msg_hash` / `pending_hash`), returns the unsigned tx. The client signs. `relay()` only sends
  a transaction whose message hash equals the stored one (apps/api/src/live/chain.ts:86-122). Good: the client cannot change
  the instructions the server built.
- Sponsorship: when FEE_PAYER_KEY is set, the server is the fee payer and co-signs after `checkSponsorPolicy`
  (apps/api/src/sponsor.ts): fee payer must be the sponsor, only the user + sponsor may sign, no address lookup tables,
  max 12 instructions, programs limited to ComputeBudget/System/Token/ATA/Jupiter Perps, the sponsor may not appear in any
  instruction's accounts, System program only `Transfer` from the user, CU price ≤ 500,000 µlamports, CU limit ≤ 1,000,000.
  Worst-case priority fee per tx ≈ 0.0005 SOL + base fees.
- Rate limit: 30 sponsored tx per user per hour (`SPONSOR_HOURLY_LIMIT`), counted from the `sponsored` table.
- Collateral cap $1,000 per order; leverage 1.1–100×; stop must be inside the liquidation price.

## Findings

### F1 — Sponsor wallet can be drained by sybil accounts and concurrent requests (Medium)
- apps/api/src/index.ts:139-170 (`POST /api/sponsor`) and apps/api/src/live/chain.ts:98-121 (`relay`).
- Limits are per Privy user only. Privy sign-ups are free/automatable, so an attacker scales linearly with accounts. There is no
  global/daily budget, no fee-payer balance floor, no per-IP or per-wallet-age gate.
- The count check (`SELECT COUNT(*) ... created_at > unixepoch()-3600`) happens before send and the insert happens after send:
  concurrent requests from one user all pass the check (TOCTOU), bypassing the hourly cap.
- `POST /api/sponsor` co-signs *any* user-built transaction that passes the policy, not only server-built trades. Allowed
  programs include SPL Token and System transfer, so anyone signed in can get free arbitrary token/SOL transfers (spam, dusting)
  paid by us, up to the per-user limit.
- Transactions are simulated then sent with `skipPreflight`; a transaction crafted to pass simulation but fail on-chain (state
  race) still costs the fee payer.
- Fix: remove the generic `/api/sponsor` co-sign route (only sponsor server-built, hash-matched transactions); atomic
  rate-limit (insert/reserve before sending, or a Durable Object counter); global daily SOL budget with circuit breaker; keep the
  fee payer topped up with a small float only; per-wallet first-use gating (e.g., must hold ≥ X USDC).

### F2 — Exit can fail when the price feed is stale or the market moves fast (Medium, funds-at-risk by inability to exit)
- apps/api/src/live/chain.ts:45-69 `getPrices` falls back to Coinbase, then to the *last good value forever*.
- packages/jupiter/src/trade.ts:151-157 `buildClose` sets `priceSlippageUsd = price × (1 ∓ 1%)`. If the server price is stale
  or the market moves > 1% between build and keeper execution, the close request is rejected and the user stays in the position.
  Same 1% on opens (safe direction: the order just fails).
- Order validation (stop/target vs liquidation) also uses this possibly stale price.
- Fix: read the on-chain oracle Jupiter uses (Pyth/Edge price in the custody) with a max staleness; refuse to build if stale;
  use wider, user-visible slippage for closes and stops (exits should prefer getting out); show retry with a wider band.

### F3 — Wallet binding trusts the client (Low)
- apps/api/src/index.ts:102-114 `POST /api/me` binds whatever address the client sends, without proving it belongs to the
  Privy user (no check against Privy linked accounts or a signed message). An attacker can bind someone else's address to their
  account. They still can't move that wallet's funds (relay requires the wallet's own signature), but they can read its balances
  through our RPC and create orders/positions rows pointing at it.
- Fix: verify the wallet against the Privy user's linked embedded wallet (Privy server API / identity token claims) or require a
  signed nonce; enforce wallet uniqueness across users.

### F4 — Fee-payer private key lives as a plaintext Worker secret (Low/Informational today, High for a vault)
- apps/api/src/index.ts:28-37 and chain.ts:20-29 parse `FEE_PAYER_KEY` (JSON byte array) into memory in every isolate.
- Acceptable for a small gas float. Not acceptable for any key that can move vault/staker funds: those must not live in the
  Worker (use an MPC/KMS signer with policy, or a multisig, with on-chain caps).

### F5 — Error responses leak internals (Low)
- apps/api/src/index.ts:42-48 returns `detail: msg.slice(0,200)` for 500s (RPC URLs with API keys in error text could leak).
- Fix: log details server-side, return a generic message and an error id.

### F6 — No server-side stop/exit execution guarantee (Design note)
- stepPosition (apps/api/src/live/flow.ts:70-76) cannot close by itself; timed exits only ask the user to sign. Protection relies
  on Jupiter trigger orders being placed after fill (`needs: 'protect'`). Between fill and protect, positions are unprotected.
- Fix: bundle TP/SL triggers in the same flow as the open (or immediately after fill via a session signer with a strict policy).

## Things done well
- Server builds every transaction; relay enforces exact message hash. Users always sign with their own wallet.
- Sponsor policy blocks the sponsor appearing in instructions, ALTs, extra signers, durable-nonce/system instructions other than
  transfer, and caps compute price/limit.
- Simulation with sigVerify before send. Idempotency keys on orders. Collateral cap during early launch.
- Privy JWT verified with issuer/audience and ES256 key.
