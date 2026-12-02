# Jupiter Perps integration notes (Phase 0)

Checked on mainnet, 2026-11-20. Nothing was signed or sent: every check ran as `simulateTransaction` with signature checks off.

## Verdict
**Jupiter Perps works for easy.perp.** We can open, close, take-profit and stop-loss from our own code, with a separate fee payer. One thing is missing: we can't create **limit orders** ourselves. "Wait for dip" needs our own price watcher (see below).

## Program and accounts
| | Address |
|---|---|
| Perps program | `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` (exists, executable) |
| JLP pool | `5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq` (owned by the program; 6 custodies) |
| Event authority | `37hJBDnntwqhGbK7L6M1bLyvccj4u55CCUiLPdYkiqBN` |
| Custody SOL / ETH / BTC | `7xS2gz2b…1wdz` / `AQCGyheW…EjEn` / `5Pv3gM9J…ALkm` |
| Custody USDC / USDT | `G18jKKXQ…EZa` / `4vkNeXiY…ETkk` |

Full addresses are in `src/constants.ts`. The pool lists 6 custodies; we use 5.

## Client
- IDL: legacy Anchor 0.1.0 JSON from the community repo `julianfssen/jupiter-perps-anchor-idl-parsing` (last commit 2025-09-07), copied to `src/perpetuals.idl.json`. The reference examples are in `vendor/` (read only, not built).
- `pnpm codegen` uses Codama to generate a typed `@solana/kit` client into `src/generated/`.
- **The IDL is behind the chain.** Live `Position` accounts are **216 bytes**; the IDL describes 210, so fields were appended on chain. Decode the first 210 bytes (`getPositionDecoder().decode(data.slice(0, 210))`), and **don't filter by `dataSize: 210`** (it returns nothing). Custody and Pool still decode correctly. Re-check this before relying on any other account.
- Recent transactions are **version 1**, so `getTransaction` needs `maxSupportedTransactionVersion: 1`. Our builder still emits v0, which simulates fine.

## Live parameters (`pnpm read`)
| | SOL | ETH | BTC |
|---|---|---|---|
| Open / close fee | 0.06% / 0.06% | 0.06% / 0.06% | 0.06% / 0.06% |
| Borrow fee per hour | 0.00151% | 0.00128% | 0.00146% |
| Borrow APR | 13.2% | 11.2% | 12.8% |
| Utilization | 10.4% | 7.2% | 22.1% |
| Linear price impact at $2k size | 0.01% | 0.01% | 0.01% |
| Max leverage (on chain) | 500× | 500× | 500× |
| Max position size | $10M | $20M | $20M |
| Oracle (dovesAg) max age | 5s | 5s | 5s |

`packages/core` now uses these numbers for simulation: impact 0.01%, borrow per market, max leverage 500.

## What we can and can't do as a third party
Our app signs as the owner only. Instructions that need Jupiter's `keeper` and `apiKeeper` to co-sign are off limits.

| Need | Instruction | Owner-only? | Simulated |
|---|---|---|---|
| Market open / increase | `createIncreasePositionMarketRequest` | yes | ✓ short SOL with $10 USDC; ✓ long SOL paying with native SOL (wrapped) |
| Take-profit | `createDecreasePositionRequest2` with `requestType: Trigger`, `entirePosition: true` | yes | ✓ long BTC, ✓ short SOL |
| Stop-loss | same as take-profit, trigger on the other side | yes | ✓ long BTC, ✓ short SOL |
| Market close | `createDecreasePositionMarketRequest` with `entirePosition: true` | yes | ✓ long BTC, ✓ short SOL |
| Sponsored gas (separate fee payer) | any of the above | yes | ✓ |
| **Limit order (open at a price)** | `instantCreateLimitOrder` | **no**: needs keeper + apiKeeper | n/a |
| Instant (single-tx) open/TP-SL | `instantIncreasePosition`, `instantCreateTpsl` | **no** | n/a |

Compute: roughly 87k–110k CU per request. We set the limit from the simulation result plus headroom.

### Rules the program enforces
- **The trigger has to sit on the correct side of the current price.** A long stop above the current price, or a short stop below it, fails with `TriggerPriceSlippage` (6038). Our UI computes the stop from entry, so check it against the live price before submitting.
- `priceSlippage` is the worst acceptable price in USD (6 decimals): above market for long opens and short closes, below market for short opens and long closes.
- Longs use the asset as collateral, shorts use USDC. Opening a long **with USDC** needs `jupiterMinimumOut` from a Jupiter swap quote. That flow is not built yet; we've tested native SOL and USDC-for-shorts.
- Each request creates a PositionRequest PDA (seeded by a random `counter`) plus its ATA. The keeper executes the request, then closes it.

## Effect on the product and the plan
1. **"Wait for dip" = our own watcher.** A `PositionWatch` Durable Object watches the oracle and submits a market open when the price reaches the dip. Signing needs the Privy session signer (Phase 4). The UI wording now says "we wait for $X, then enter" instead of "limit order".
2. **Planned exit and target become native trigger requests.** They live on chain and fire even if our servers are down. Two requests per position.
3. **Validate the stop against the live price** before submit, and show a clear error if the price has already passed it.
4. **Long with USDC needs the swap quote.** Until that's built, longs pay with SOL (or the asset) and shorts with USDC.
5. **Watch the IDL drift.** Pin the decoders to the live sizes and keep a smoke test (`pnpm simulate`) in CI.

## Scripts
```bash
pnpm --filter @easyperp/jupiter codegen     # regenerate src/generated from the IDL
pnpm --filter @easyperp/jupiter read        # live fees, borrow, utilization, limits (read only)
pnpm --filter @easyperp/jupiter simulate    # build + simulate every request against real positions (read only)
pnpm --filter @easyperp/jupiter live -- --keypair <wallet.json>          # dry run with YOUR wallet: simulate only
pnpm --filter @easyperp/jupiter live -- --keypair <wallet.json> --send   # REAL: open $10/3x short, TP+SL, close
```
Set `RPC_URL` to a private endpoint. The public one rate-limits the scans.

## Still to confirm with a real round trip (`live --send`, run by a person)
- How long the keeper takes to execute a market request.
- Whether TP and SL requests are removed when the position closes.
- Realized PnL vs. our `settle()` estimate, to feed the receipt.

## Phase 5 additions (2026-11-21)
- **Longs can be paid in USDC.** `createIncreasePositionMarketRequest` with `inputMint = USDC`, collateral custody = the asset, and `jupiterMinimumOut` from `lite-api.jup.ag/swap/v1/quote` (USDC → asset, 1% slippage). Simulates on mainnet for SOL, ETH and BTC.
- **TP and SL fit in one transaction**: two `createDecreasePositionRequest2` Trigger requests, about 185k–210k CU. We set a 400k limit.
- **Payouts:** longs receive the asset (no swap on close), shorts receive USDC.
- **Use a private RPC in the Worker.** `api.mainnet-beta.solana.com` answers **403** to requests from the Workers runtime; `solana-rpc.publicnode.com` worked for testing.
- Prices come from `lite-api.jup.ag/price/v3` (no key).
