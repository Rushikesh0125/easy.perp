# easy.perp funding vault (Phase 1)

A Solana program (Anchor 0.32.1) that lets stakers' USDC reimburse traders' **Jupiter Perps borrow fees for the
first 24 hours** of each position, funded by an app fee on each open. Phase 1 trusts no off-chain key with payouts:
every amount is computed on chain from Jupiter's own accounts. Design and security review:
[reports/Solana funding vault security design.md](../reports/Solana%20funding%20vault%20security%20design.md).

## How money moves

| Step | Instruction | Who | Money |
|---|---|---|---|
| Stake | `deposit` | staker | USDC → vault, shares minted (virtual-share offset, never zero) |
| Unstake | `request_withdraw`, then `complete_withdraw` after 7 days | staker | pays the **lower** of the value at request and at completion; reserved payouts can't be withdrawn |
| Open a trade | `collect_fee` (inside the trader's own Jupiter open transaction) | trader | fee (1–10 bps, now 2) → escrow, under a receipt keyed by the Jupiter PositionRequest |
| Fill proven | `register_jup_coverage` | anyone (the app's crank) | fee → 70% stakers (vests over 24h) / 30% treasury; the day's maximum payout is reserved |
| Trade never filled | `refund_fee` after 15 min | anyone | fee → back to the trader |
| 24h later, or the position changed, or the trader closes | `checkpoint_jup` | anyone (trader: any time) | records `min(borrow, cap)` owed |
| Pay | `settle_jup_coverage` | anyone | owed USDC → the **Jupiter position's owner** (read from Jupiter, never from the app) |

Borrow = (collateral custody `cumulativeInterestRate` − the position's `cumulativeInterestSnapshot`) × size / 1e9,
prorated to the covered part of the window and capped at `cap_bps` per year (30% for SOL/ETH/BTC). Verified on mainnet:
offsets in [src/jupiter.rs](programs/funding_vault/src/jupiter.rs); shorts accrue on the USDC (collateral) custody.

Safety limits (in code, not settings): fee 1–10 bps, staker share 50–90%, caps ≤ 50%/yr, daily payouts ≤ 0.1–5% of
assets, 24h window, 7-day cooldown, pause ≤ 72h (withdrawals keep working), loss breaker (new coverage stops below
30% of the reference share price, resumes at 45%), new reservations ≤ 50% of free assets, per-market covered size cap,
TVL cap. Shares are an internal, non-transferable balance (a transferable share token would let stakers dodge the cooldown).

## Build and test

```powershell
cd onchain; anchor build
```

```powershell
cargo test --manifest-path onchain/programs/funding_vault/Cargo.toml --lib
```

```powershell
cargo test --manifest-path onchain/tests-litesvm/Cargo.toml
```

- Host tests (11): share maths, fees, reservations, prorating, vesting, and parsing the real Jupiter account bytes.
- LiteSVM tests (11): the compiled program with real mainnet Jupiter accounts. Full fee → coverage → payout cycle with exact
  amounts, the cap, early-checkpoint rules, fake/mismatched accounts, refunds, cooldown, pause, daily cap, governance bounds.
  The test crate pins Rust 1.98.1 (`tests-litesvm/rust-toolchain.toml`) because LiteSVM 0.18 needs it.
- Refresh the Jupiter fixtures: `npx tsx packages/jupiter/scripts/probe-borrow-layout.ts onchain/fixtures` and
  `probe-shorts.ts onchain/fixtures`.
- After changing the program: copy `target/idl/funding_vault.json` to `packages/vault/src/funding_vault.idl.json` and run
  `pnpm --filter @easyperp/vault codegen`.

## End to end on a mainnet fork

Runs the whole system with no real funds: a local [Surfpool](https://github.com/solana-foundation/surfpool) fork of
mainnet (Jupiter Perps' real deployed program and accounts), the vault deployed on it, the real API (`wrangler dev`,
`VAULT_ENABLED=1`, its OrderWatch crank) pointed at the fork, and a script that drives users through it. Jupiter's
off-chain keeper, interest accrual and time are simulated with Surfpool cheatcodes. Last result: **23/23 checks** on a
fresh fork (22/22 twice before the crank switched to the chain clock).

What it checks (`apps/api/scripts/e2e-vault.ts`):
1. **Stake:** the staker deposits $10,000.
2. **Trade A, 24h path** (SOL short opened through the API):
   - the API quotes the $0.02 fee, and the trader pays collateral + fee;
   - the fee is escrowed under a receipt, and Jupiter's real program accepts the request;
   - simulated fill, then the API crank registers coverage: $0.082 reserved, fee split $0.014 / $0.006;
   - the API shows "covered";
   - after a 24h time skip the API crank, on its own, checkpoints and pays exactly $0.016548; the API shows it as paid
     back, the reservation is released and the record closes.
3. **Trade B, close path** (ETH short): the API-built close carries the trader's checkpoint ($0.00414 owed for 6h).
   After the simulated close, the API crank pays it and the API receipt shows "borrow fee paid back".
4. **Trade C** (BTC short) never fills: the fee is refunded after 15 minutes.
5. **Withdraw:** the staker withdraws after the 7-day cooldown at the lower of the two values.

Steps (PowerShell, from the repo root; Surfpool's Windows binary comes from its GitHub releases):

```powershell
pnpm --filter @easyperp/api e2e:vault:setup
```

Start the fork (launch config `surfpool`, or `surfpool start --rpc-url <mainnet RPC> --port 8899 --no-tui --no-studio --no-deploy`), then:

```powershell
solana airdrop 100 (solana-keygen pubkey apps/api/.e2e/admin.json) --url http://127.0.0.1:8899
```

```powershell
solana program deploy onchain/target/deploy/funding_vault.so --program-id onchain/target/deploy/funding_vault-keypair.json --keypair apps/api/.e2e/admin.json --url http://127.0.0.1:8899
```

```powershell
pnpm --dir apps/api exec wrangler d1 migrations apply easyperp --local --persist-to .wrangler/e2e
```

Start the e2e API (launch config `api-e2e`: `wrangler dev --port 8788 --env-file apps/api/.e2e/e2e.env --persist-to .wrangler/e2e`), then:

```powershell
pnpm --filter @easyperp/api e2e:vault
```

Use a fresh fork and fresh keys (`e2e:vault:setup`) for each run: a rerun would reuse the previous run's Jupiter
position addresses. The crank decides the 24h settlement on the chain clock (the clock the program checks), so after
the time skip the API settles trade A on its own. The keeper and interest are simulated.

Then check the Earn API on the same fork (stats, my stake, stake → withdrawal request → cancel, built by the API and
signed by the trader's wallet, and a swapped transaction refused by the hash check). It measures changes from the
current stake, so it can be rerun:

```powershell
pnpm --filter @easyperp/api e2e:earn
```

## Trading on a mainnet fork (no vault)

The live trading flow against Jupiter's real program on a local Surfpool fork, with no vault to deploy and no real
funds. Each run makes a fresh trader wallet (0.05 SOL + $100 USDC), so it can be rerun on the same fork. Jupiter's keeper
is simulated. Last result: **25/25**.

What it checks (`apps/api/scripts/e2e-trade.ts`): order validation; a SOL long paid in USDC (with Jupiter's swap
route) is accepted by Jupiter's program; tampered and unsigned transactions are refused; the sponsor pays the network
fee and the trader's SOL only goes to rent; fill → position → exit and target set on chain; a close the keeper refuses
puts the position back to open with a wider limit (2% → 4%); the retry closes and writes the receipt from Jupiter's
realised result; an order the keeper never fills fails with a clear message.

Once:

```powershell
pnpm --filter @easyperp/api e2e:trade:setup
```

```powershell
pnpm --filter @easyperp/api db:migrate:fork
```

Then start the fork (launch config `surfpool`) and the fork API (launch config `api-fork`: `wrangler dev --port 8789
--env-file apps/api/.e2e/trade.env --persist-to .wrangler/fork`), and run:

```powershell
pnpm --filter @easyperp/api e2e:trade
```

On the fork, the simulated keeper deletes requests instead of closing them, so their rent isn't returned. A run uses
about 0.026 SOL of rent across 6 requests; on mainnet Jupiter's keeper returns it.

### Using the web app on the fork (real Google sign-in)

Needs your Privy app in `apps/api/.dev.vars` and `apps/web/.env.local`. `e2e:trade:setup` copies `.dev.vars` into
`.e2e/fork-live.env` with the fork's RPC and fee payer, so rerun it after changing `.dev.vars`. Start, in this order:
launch configs `surfpool`, `api-fork-live` (port 8787) and `web` (5173), then the fork keeper:

```powershell
pnpm --filter @easyperp/api fork:keeper
```

The keeper stands in for Jupiter's keeper: it fills and closes requests at the live price (read from the fork API's
`/api/prices`, so it adds no load on Jupiter's rate-limited price API), fires exit and target triggers when the live
price crosses them and cancels the other one, and gives every wallet that signs in 0.05 SOL + $500 USDC on the fork.
It also writes the live price and the fork clock into Jupiter's oracle accounts every 2 seconds: the program refuses
exit / target requests when its oracle is more than 5 seconds old, and nothing else updates it on a fork. Only one
keeper can run at a time (it holds port 8897); a second one exits. Stopping it from a terminal that only kills `pnpm`
can leave the node process running, so check before starting another. In the app: sign in with Google, then Account → Execution venue → live. Simplifications: payouts are always in
USDC (Jupiter pays longs in the asset), borrow isn't charged, and closes ignore the slippage limit.
`pnpm --filter @easyperp/api fork:fund <wallet>` tops up a wallet by hand. The keeper also keeps signed-in wallets above
0.01 SOL, since it deletes requests instead of returning their rent.

#### With the funding vault (Earn and covered trades)

Uses the throwaway admin and staker keys from `e2e:vault:setup` (run it once if `apps/api/.e2e/admin.json` is missing).
With Surfpool running, deploy the vault to the fork:

```powershell
solana airdrop 10 (solana-keygen pubkey apps/api/.e2e/admin.json) --url http://127.0.0.1:8899
```

```powershell
solana program deploy onchain/target/deploy/funding_vault.so --program-id onchain/target/deploy/funding_vault-keypair.json --keypair apps/api/.e2e/admin.json --url http://127.0.0.1:8899
```

Then initialize it (fee 2 bps, SOL / ETH / BTC markets, a $10,000 stake from the test staker) and turn it on for the
fork API, and restart `api-fork-live`:

```powershell
pnpm --filter @easyperp/api fork:vault
```

```powershell
$env:FORK_VAULT = "1"; pnpm --filter @easyperp/api e2e:trade:setup
```

Earn then stakes and withdraws against the real program, trades pay the 2 bps fee, and the API crank registers each
fill's coverage. The fork's clock drifts from real time (it fell hours behind in a long session), and the vault decides the 24h window
on that clock, so coverage countdowns don't match the wall clock.

## App integration (off until `VAULT_ENABLED=1`)

- `POST /api/orders` prepends `collect_fee` to the open; the response includes `appFee` (USD).
- `POST /api/positions/:id/close` prepends the trader's `checkpoint_jup` when the position has active coverage.
- The OrderWatch Durable Object is the crank: registers coverage after the fill, settles after 24h or after the close
  (retrying through the daily cap), and refunds fees of orders that never filled. It signs with the fee-payer key, which
  gains no power over vault funds because every crank instruction is permissionless and verified on chain.
- The sponsor policy allowlists the vault program; the sponsor still can't appear in any instruction's accounts.
- Earn (`apps/api/src/earn.ts`): `GET /api/vault/stats` (public; records an hourly share-price snapshot for the yield
  estimate), `GET /api/vault/me`, `POST /api/vault/tx` (deposit, request, cancel, complete for the signed-in user's
  wallet) and `POST /api/vault/tx/:id/submit` (relays only the exact prepared message). The web app's Earn tab uses
  these in live mode and a simulated vault in demo mode.

## Before mainnet (not done)

1. Generate the real program keypair (the one in `target/deploy` is a local dev key) and update `declare_id!`,
   `Anchor.toml` and the IDL.
2. Deploy with the upgrade authority set to a **Squads multisig** (≥ 4-of-6, hardware wallets, a time lock longer than
   the 7-day cooldown, e.g. 8 days). Separate multisigs for admin and upgrades; a separate pauser key; no durable-nonce
   signing for governance.
3. `initialize` with a treasury token account owned by the ops multisig and a small TVL cap ($50k–$250k), then
   `set_market` for SOL (1), ETH (2), BTC (3) with each asset's Jupiter custody and `cap_bps = 3000`.
4. A Solana-specialist audit, a verified build (`solana-verify`), a bug bounty, and monitoring on the program's events.
5. Then set `VAULT_ENABLED=1` and apply D1 migration 0008.

Known Phase 1 limits: the custody's stored interest rate can lag by seconds on quiet custodies (this favours the vault);
increasing an already covered position doesn't add coverage (the fee is refunded); the breaker reference price is set
at launch.
