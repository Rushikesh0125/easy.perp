# Phoenix Perps spike

Checked on mainnet, 2026-12-08, with `@ellipsis-labs/rise` 0.13.0. Nothing was signed or sent. Every check ran as `simulateTransaction` with signature checks off. To re-run: `pnpm --filter @easyperp/phoenix spike` (reads `RPC_URL` from `apps/api/.dev.vars`).

## Verdict
**Phoenix works for easy.perp.** The two blockers from the venue comparison are cleared:
- **Access:** a brand-new wallet can sign up through the public API, without an invite code.
- **Workers:** the SDK bundles and runs in workerd.

A resting "wait for dip" limit order and a stop-loss attached to it both simulate on mainnet. They don't need a keeper co-sign or our own price watcher.

## Results
| Check | Result |
|---|---|
| Invite check for a fresh wallet | `whitelisted: false`. **Active traders also return `false`**, so the flag doesn't gate trading (access codes are retired). |
| Sign-up: `POST /v1/exchange/build-register-ixs` for a fresh wallet, fees paid by another wallet | ✓ 2 instructions, ~26k CU. The response names a Phoenix `traderOnboarder` that must co-sign: we sign, then submit through `POST /v1/exchange/send-register-ixs`, and Phoenix adds its signature. **Phoenix stays in the loop for sign-up**, but not for orders. |
| Resting limit buy 10% below mark (cross margin) | ✓ |
| Same order with a separate fee payer (sponsored gas) | ✓ |
| Limit buy + stop-loss (`buildPlaceLimitOrderWithConditionals`, preceded by `buildCreateConditionalOrdersAccount`) | ✓. Without the create instruction it fails: `ConditionalOrderHeader. Size: 0, Expected: 96`. The account is created once per trader. |
| SDK inside a Worker (`worker/`, `wrangler dev`) | ✓ Read stats, loaded exchange metadata, built the limit order and register instructions. 2.6 s cold, mostly the metadata bootstrap. Bundle: 2.0 MB raw / 343 KB gzip. |

## Gotchas
- **Compute:** the default 200k CU per instruction is not enough. `PlaceLimitOrder` also activates "cold" traders and runs a spline uncross, so it costs **190k–680k CU**. Set the compute limit from the simulation result. Sponsored gas costs more than on Jupiter (~90–110k CU).
- **Conditional packets** are a tagged union: pass `{ __kind: "Limit", ...packet }`, not the bare packet from `orderPackets.buildLimitOrderPacket`.
- **Trader capabilities:** the snapshot shows `state: "cold"`, with `placeLimitOrder` available only `viaColdActivation`. The order instruction activates the trader itself, which costs extra CU.
- **Market fills don't name traders.** To find accounts we read the first signer of each fill transaction.
- **Triggers:** stop-loss and take-profit orders are evaluated on the mark price and placed on the book by Phoenix. The SDK has no public "execute conditional" instruction, so a Phoenix keeper fires them. That's the same trust model as Jupiter's keepers.
- **Flight docs:** they say to use **an embedded wallet per user**. A raw wallet shares its Phoenix state across every app the user trades on. Privy embedded wallets already fit this.

## SOL market (2026-12-08)
| | |
|---|---|
| Taker / maker fee | 0.035% / 0.005% |
| Max leverage | 25x (one real tier, up to the OI cap) |
| Maintenance margin | 50% of initial (`maintenanceBps` 5000) |
| Funding | settled hourly, over an 8-hour period; max 0.218% per hour; currently ~0.0013%/h (11% APR) |
| Lot / tick | base lots 2 decimals (0.01 SOL); tick 100 |
| Mark / OI / 24h volume | $59.88 / 40.4k SOL (~$2.4M) / $6.6M |

## Effect on easy.perp
- "Wait for dip" becomes a resting limit order with a stop-loss attached in **one transaction**. The OrderWatch Durable Object and the pre-signed durable-nonce entries aren't needed on this venue.
- Sign-up needs a one-time step: register the trader, then deposit USDC. Both can be sponsored. This step would replace "pay from wallet per position".
- `packages/core` needs a `PHOENIX` VenueParams entry: funding carry, order-book fees, 25x cap. Simulated fills need book depth rather than a flat price-impact charge.
- Cache exchange metadata in a Durable Object so each request doesn't pay the 2.6 s bootstrap.

## Integration (2026-12-08)
Phoenix is now the default venue, and Jupiter stays selectable in Account → Execution venue.

| Layer | What |
|---|---|
| `packages/core` | `PHOENIX` VenueParams (fees, funding carry, per-market leverage and margin via `bySym`), `VENUES`, `venueById`, `onVenue`. `calc` reads carry, depth, margin from `onVenue`. |
| `packages/phoenix/src` | Adapter: `readAccount`, `readMarkets`, `buildRegister`/`sendRegister`, `buildOpen`, `buildClose`, `buildCancel`, `buildWithdraw`. Market configs cached 10 min, stats 3 s (Phoenix's API returns 429 otherwise). |
| `apps/api/src/live/phoenix.ts` | `/api/phoenix/*`: account, register, orders, positions/:sym/close, orders/:sym/cancel, withdraw, tx/:id/submit, tx/:id. Migration `0016_phoenix.sql` (`phx_txs`). The sponsor policy allows the Phoenix and Ember programs. |
| `apps/web` | `lib/phoenix.ts` (order flow, background refresh, `phoenixAsLive` maps the account onto the Positions screen's own types). Positions has one live screen for every venue (`screens/LivePositions.tsx`); each card has a venue tag. Venue picker and Phoenix balance/withdraw in Account. `VENUE` in `store.ts` is now a live view of the picked venue. |

How a trade maps onto Phoenix:
- **Margin:** cross margin, subaccount 0. An open deposits only the shortfall: `collateral - withdrawable`. Closes pay into the Phoenix balance; Withdraw brings it back to the wallet.
- **Enter now:** an IOC order capped 1% from Phoenix's mark, then `PlacePositionConditionalOrder` (exit + target, 100% of the position) in the same transaction. Phoenix only attaches triggers to **limit** orders ("Order type must be Limit or PostOnly"), hence the two instructions.
- **Dip entry:** `PlaceLimitOrderWithConditionals`. **No expiry:** Phoenix refuses a time limit on a limit order with exits attached ("Attached LO cannot have TIF"), so it rests until it fills or the user cancels.
- **One trade per market:** Phoenix nets a market into one position, and a conditional must oppose it ("StopLossPositionDirectionMismatch"). The API refuses a second trade or dip on a market that already has one.
- **One target per trade:** the API refuses extra targets, and the web sends only the end of the drawn line.
- **Sign-up:** the wallet pays fee and rent; the transaction goes through Phoenix's `send-register-ixs` (onboarder co-sign), not our relay.
- **Not built:** receipts for Phoenix trades. A close shows up as an estimated result in the record of reads; Phoenix's trade history API could replace that.

Checks: `pnpm --filter @easyperp/phoenix simulate` (adapter, mainnet simulation). `apps/api/scripts/e2e-phoenix.ts` calls every route on a local Worker (PRIVY_APP_ID=e2e_app, INSECURE_SKIP_WALLET_CHECK=e2e, no FEE_PAYER_KEY, RPC_URL set) and simulates what they build: 19/19 passed against trader `BdHBxJ…` (one with no SOL position). Nothing was signed or sent.

## Fork mode (local Surfpool mainnet fork)
Phoenix's API can't see fork state, and Phoenix's onboarder doesn't co-sign sign-ups there. With `PHOENIX_FORK=1` and a localhost `RPC_URL` (in `apps/api/.e2e/fork-live.env`), the API:
- reads the trader account from the chain (`readAccountOnchain`, via the SDK's `decodeTrader`). Collateral, sizes, entries and funding match the API exactly (checked on mainnet). P&L and free balance are estimates from Phoenix's live marks. Liquidation price, stop, target and resting orders are not read.
- sends sign-up straight to the fork RPC. Surfpool must run with `--skip-signature-verification` (the `surfpool` launch config does).

**Prices:** Phoenix refuses orders when a market's mark is stale (`OracleMarkPriceUnavailable`; the price parts go stale after 50 slots, about 20 s). Marks live in the `PerpAssetMap` account (`2nHGAa…`), which Phoenix's keepers update on mainnet. Surfpool copies an account only once, and `surfnet_resetAccount` doesn't fetch it again. So run `pnpm --dir apps/api fork:phoenix-sync` next to Surfpool. Every 4 s it copies the PerpAssetMap and each market and spline account (SOL, ETH, BTC) from mainnet, and moves the fork's clock up to mainnet's slot (Surfpool falls about 70 slots behind every 4 s). Trader accounts and the trader registry aren't touched.

On a fork, stops, targets and dip entries never fire: Phoenix's keeper doesn't run there. A resting order disappears at the next copy of its market.

**Workers:** a promise started in one request can't settle in another ("This promise was created by a request that has since ended"). The adapter keeps only finished results between requests: the loaded client and the cached market data. It never keeps a pending load. Fork mode surfaced this, because its account read creates the client without loading it.

Checks (throwaway wallets, fork only, all passed 2026-12-08):
- `pnpm --dir apps/api fork:phoenix`: sign-up, deposit $10 + open SOL long $50 with exit/target, close, withdraw, built by the adapter.
- `tsx scripts/fork-phoenix-api.ts 8789`: the same through the API (`api-fork` launch config, `.e2e/trade.env` with `PHOENIX_FORK=1`), as the web app does it.
