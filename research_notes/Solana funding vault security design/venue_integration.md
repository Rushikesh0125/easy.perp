# Venue integration: how a Solana funding vault learns, verifies and settles users' funding/borrow costs (Jupiter Perps, Hyperliquid/HIP-3, cross-chain)

Research date: 2026-11-29. About 30 tool calls; primary docs used where reachable. Items marked [UNVERIFIED] or [DATED] need checking before they are relied on.

## 1. Jupiter Perps: borrow-fee accrual, on-chain records, verifiability, order flow, integrator fees

### Takeaway
Jupiter Perps (JLP-pool markets SOL/ETH/BTC) records everything a Solana program needs to compute a user's borrow cost on-chain. The `Position` account holds `cumulativeInterestSnapshot` and `sizeUsd`. The collateral `Custody` account holds a monotonically increasing `fundingRateState.cumulativeInterestRate`. The vault can therefore read both accounts and compute the accrued borrow fee trustlessly, without an oracle. The exact scaling constant must come from the IDL or source, because the docs do not give it. Jupiter has no documented integrator or referral fee for perps. A frontend has to charge its own fee as a separate instruction (for example a USDC transfer) in the same transaction, or out of band.

### Cited Findings
**Borrow fee model**
- Borrow fee accrues continuously on the **full position size**, does not compound, and is calculated as `Borrow Fee (USD) = Position Size × Hourly Borrow Rate × Hours Open` — [Jupiter Perps fees](https://docs.jup.ag/user-docs/trade/perps/fees.md)
- The rate comes from a per-asset utilization curve (utilization = locked ÷ owned liquidity). The annual rate rises slowly up to a target utilization and then steeply toward a max. Hourly = annual ÷ 8,760. Longs use the market asset's custody curve and shorts use USDC's, which includes USDC lent via JLP Loans — [Jupiter Perps fees](https://docs.jup.ag/user-docs/trade/perps/fees.md)
- Borrow fees are **not charged separately**. They are "settled from your collateral when you change or close the position", including on add or withdraw collateral, and in the meantime they reduce effective collateral and move the liquidation price closer — [Jupiter Perps fees](https://docs.jup.ag/user-docs/trade/perps/fees.md)
- Current curve parameters live in each custody's `jumpRateState` (`minRateBps`, `targetRateBps` at `targetUtilizationRate`, `maxRateBps`). The legacy `fundingRateState.hourlyFundingDbps` is set to 0 on every custody — [Jupiter Perps technical reference](https://docs.jup.ag/user-docs/trade/perps/technical-reference)
- [DATED] Older docs gave `hourlyBorrowRate = (hourlyFundingDbps/1000) × utilizationPct` (linear). It has been superseded by the dual-slope jump-rate model — [search summary of Jupiter preview/forum pages](https://discuss.jup.ag/t/chaos-labs-borrowing-rate-jump-rate-model-recommendations/29203)

**On-chain fields**
- `Position` fields: `owner`, `pool`, `custody`, `collateralCustody` (borrow rates come from it), `openTime`, `updateTime`, `side`, `price`, `sizeUsd` (0 = closed), `collateralUsd`, `realisedPnlUsd`, `cumulativeInterestSnapshot` (u128), `lockedAmount`, `bump` — [Position account](https://developers.jup.ag/docs/perps/position-account.md)
- `Custody.fundingRateState`: `cumulativeInterestRate` (u128, updated whenever borrowed or total assets change), `lastUpdate` (i64), `hourlyFundingDbps` (u64, now 0). The difference between the custody's `cumulativeInterestRate` and the position's `cumulativeInterestSnapshot` determines the position's borrow fee — [Custody account](https://developers.jup.ag/docs/perps/custody-account.md)
- Program ID appears as `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` in the docs' Solscan IDL link. The docs only link to it and do not state it as the program ID — [Custody account](https://developers.jup.ag/docs/perps/custody-account.md)
- Jupiter's own "Perps API" page says the API is "still a work in progress". It points to a community repo for parsing the Anchor IDL and interacting on-chain: https://github.com/julianfssen/jupiter-perps-anchor-idl-parsing — [Jupiter Perps API overview](https://developers.jup.ag/docs/perps)

**Order flow (request/keeper)**
- Request path: the trader submits a request transaction, which creates a `PositionRequest` PDA plus an ATA holding tokens in transit. One of two off-chain keepers polls the request, validates it and submits a second transaction to execute. The trade is final only when that second transaction confirms. Limit and TP/SL orders use this path — [Technical reference](https://docs.jup.ag/user-docs/trade/perps/technical-reference); [PositionRequest account](https://developers.jup.ag/docs/perps/position-request-account.md)
- Instant path: for market trades, a Jupiter keeper **co-signs** the trader's single transaction and submits it immediately, with no request account. Closing from jup.ag uses this path by default — [Technical reference](https://docs.jup.ag/user-docs/trade/perps/technical-reference)
- `PositionRequest` fields include `sizeUsdDelta`, `collateralDelta`, `requestChange` (Increase/Decrease), `entirePosition`, `priceSlippage`, `jupiterMinimumOut`, `requestType` (Market/Trigger), `triggerPrice`, `triggerAboveThreshold`, `executed`, `counter`. There are **no referral fields** — [PositionRequest account](https://developers.jup.ag/docs/perps/position-request-account.md)
- Oracles: Edge (Chaos Labs) is primary, with Chainlink and Pyth for verification and fallback. If two or more oracles fail, no price update occurs. The custody `dovesOracle` field is being migrated to `dovesAgOracle` — [Technical reference](https://docs.jup.ag/user-docs/trade/perps/technical-reference)
- Fees: 0.06% base on open and close (custody `increasePositionBps`/`decreasePositionBps`). Price impact fee is linear plus additive, with base + impact capped at 1%. Request-account rent is refunded on execute or reject. No keeper fee is stated — [Fees](https://docs.jup.ag/user-docs/trade/perps/fees.md)

**Integrator fee**
- Jupiter's Referral Program (on-chain, open source) lists Swap API, Trigger API and Plugin as supported products. **Perps is not listed.** Jupiter takes 20% of swap integrator fees — [Referral program](https://developers.jup.ag/docs/tool-kits/referral-program); [Add fees to swap](https://developers.jup.ag/docs/swap/add-fees-to-swap)
- I found no Jupiter doc describing an integrator or referral fee parameter for Perps — [search over developers.jup.ag](https://developers.jup.ag/changelog/2026-06)

### Inferences
- **Trustless verification on Solana is feasible.** A vault program can take the `Position` and its `collateralCustody` as read-only accounts, check the owner is the Jupiter Perps program, and compute `accrued = f(sizeUsd, cumulativeInterestRate_now − cumulativeInterestSnapshot)`. This is a pure on-chain read and needs no CPI into Jupiter.
- **Caveat 1:** `cumulativeInterestRate` is only updated when the custody's borrowed or total assets change. A live read can lag slightly, which is negligible on liquid custodies. The vault can also replicate the accrual from `jumpRateState` and utilization up to the current slot.
- **Caveat 2:** The snapshot resets whenever the position is updated (increase, decrease, collateral change), and fees settled at that moment leave no running total in the account. To reimburse "the first 24h of borrow", the vault must either checkpoint the custody's `cumulativeInterestRate` itself at open time and at open+24h (permissionless crank), or parse the transaction history. Simplest: the vault records `(position pubkey, openTime, cumulativeInterestRate at open)` in its own PDA when the user registers, and a crank records the value at T+24h or at close. Reimbursement = `sizeUsd × Δrate × scale`, capped.
- **Caveat 3:** `sizeUsd` can change mid-window. Use the integral of size × Δrate over the window from checkpoints, or reimburse based on min(size) to bound abuse.
- **Caveat 4:** A closed position has `sizeUsd = 0` (the account may be closed or reused). Checkpointing before close needs a crank or to be bundled into the user's close transaction.
- The app's own fee can be added as an extra `spl_token::transfer` instruction in the same transaction the user signs. With the instant path, Jupiter's keeper co-signs. Whether Jupiter's co-signing keeper accepts transactions containing extra instructions is unknown (see Gaps). With the request path, the user's request transaction is entirely user-built, so extra instructions are straightforward.
- Fee-share to the vault from the app fee is then a plain SPL transfer into the vault's ATA, controlled by the app or a program.

### Gaps
- The exact scaling formula (decimals and constant) between `cumulativeInterestRate` delta and USD fee is not in the docs. Read the IDL or the community parsing repo.
- Whether the co-signed instant path permits third-party instructions or third-party frontends. Not documented.
- Whether Jupiter offers a perps-specific partner or referral program off-docs. Not found.
- Beta (GUM orderbook) markets use hourly funding, not borrow. I did not find where their funding payments are recorded, or whether they are readable by a Solana program (see §4).

## 2. Hyperliquid: builder codes, agent wallets, funding, userFunding API, HIP-3 oracle/deployer powers, USDC movement

### Takeaway
Hyperliquid gives an app builder fees (max 0.1% on perps) after a one-time user-signed approval, and per-user funding history via the public `userFunding` info endpoint (no auth). HIP-3 markets (xyz:*) have deployer-controlled oracles and funding parameters and a deployer `haltTrading` power that settles all positions at mark. All of that data is off-Solana and only attestable by the Hyperliquid validator set, so any Solana vault use needs a bridge, relayer or oracle trust assumption. USDC moves Solana→HyperCore natively via CCTP v2 with a forwarding hook. The reverse path is not covered by Circle's forwarding.

### Cited Findings
**Builder codes**
- Max builder fee is 0.1% (10 bps) on perps and 1% on spot. The user approves a max fee per builder via `ApproveBuilderFee`, signed by the **main wallet** (not an agent wallet). Users can revoke at any time and hold up to 10 active approvals. Orders carry `builder: {"b": address, "f": tenths-of-bp}`. The builder needs ≥100 USDC perps account value. Fees are processed on-chain and claimed via the referral reward claim flow. `maxBuilderFee` info query, `referral` info for totals, and daily fill CSVs at `https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/{builder}/{YYYYMMDD}.csv.lz4` — [Builder codes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes)

**Agent/API wallets**
- A master account approves an agent via `ApproveAgent`. Agents "are only used to sign", and queries must use the master address. A new unnamed agent replaces the previous unnamed one. Agents are pruned on deregistration, expiry, or when the account has no funds. Do not reuse agent addresses, because of replay after nonce pruning. Nonces: 100 highest per signer, window (T−2d, T+1d) — [Nonces and API wallets](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets)
- The docs page fetched does not explicitly state the agent wallet's withdraw/transfer restrictions. It is widely understood that agents cannot withdraw (see Gaps).

**Funding (core perps)**
- Funding is hourly (1/8 of the computed 8h rate). Rate = avg premium (5-second samples) + clamp(interest − premium, ±0.0005). Interest is fixed at 0.01%/8h (~11.6% APR, paid to shorts). Cap is stated as **0.5%/hour** in the fetched summary of the page. It is the same for all assets. Payment = size × **oracle** price × rate. Peer-to-peer, no fee — [Funding](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding)
  - [UNVERIFIED cap value] Older versions of the page (from memory, not re-verified) stated a 4%/hour cap. Confirm the current figure on the page before using it in design numbers.
- HIP-3 perps use a more responsive premium `(0.5×(impactBid+impactAsk)/oracle) − 1`, plus deployer-set multipliers and interest — [Funding](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding)

**User funding API**
- `POST /info {type:"userFunding", user, startTime, endTime?}` returns entries `{delta:{type:"funding", coin, usdc, szi, fundingRate, nSamples}, hash, time}`. HIP-3 coins appear prefixed (e.g. `"xyz:XYZ100"`). `fundingHistory` gives market-level rates. Predicted funding is only for the first perp dex. No pagination or limit is documented on that page — [Info endpoint: perpetuals](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals)

**HIP-3 deployer powers and oracles**
- Deployer must stake 500k HYPE (mainnet) and keep it ≥183 days after deploy. One perp dex per deployer. The deployer sets the oracle definition, contract specs, oracle prices and leverage limits, and can settle markets. `haltTrading` cancels all orders and **settles positions at current mark**, and can resume. Deployer fee share is 0–300%. Validators can slash the deployer's stake by stake-weighted vote: up to 100% for invalid state transitions or prolonged downtime. Slashed stake is **burned, not paid to affected users**. Validators can disable a quote asset, which disables dexs using it — [HIP-3](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals)
- `setOracle`: at least 2.5s between calls (recommended ~3s). Sets `oraclePxs`, `markPxs` (0–2 entries, medianed with the local mark) and `externalPerpPxs`. Mark falls back to local after 10s stale. Prices are clamped to 10× start-of-day, and mark moves are limited to 1% from the previous mark. `setFundingMultipliers` 0–10, `setFundingInterestRates` −0.01..0.01 per 8h, `setFundingClamps` 0–0.01 (default 0.0003), `setOpenInterestCaps` (≥ max(1M, ½ current OI)), `haltTrading {coin,isHalted}`, `setFeeRecipient`, and `setSubDeployers`, which delegates actions such as setOracle or haltTrading to other keys — [HIP-3 deployer actions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/hip-3-deployer-actions.md)
- Pyth runs a HIP-3 relayer service that signs and sends oracle updates to Hyperliquid validators from Pyth Core/Pro, SEDA, Hyperliquid or custom feeds — [Pyth HIP-3 service](https://docs.pyth.network/price-feeds/hip-3-service)
- trade.xyz: secondary sources say mark = median(oracle, oracle + 150s EMA of perp−oracle, median(bid, ask, last)). Weekend and after-hours discovery happens on the HL order book within trade.xyz "discovery bounds". trade.xyz is ~99% of HIP-3 volume (Pyth's claim) — [Galaxy research](https://www.galaxy.com/insights/research/hyperliquid-tradexyz-oracle-liquidations); [Pyth blog](https://www.pyth.network/blog/where-hyperliquid-and-pyth-line-up). I could not reach trade.xyz's own methodology doc.
- HIP-3 markets reached nearly 50% of Hyperliquid perp volume by July 2026 — [The Block](https://www.theblock.co/news/defi/2026-07-13-hyperliquid-hip-3-markets-surge-50-perp-volume-onchain-stock-trading-grows-408064)

**USDC movement**
- Solana→HyperCore: standard CCTP v2 `depositForBurnWithHook` (source domain 5 → HyperEVM domain 19). `mintRecipient` and `destinationCaller` must both be the `CctpForwarder`, otherwise funds are **permanently stuck**. The hook data ("cctp-forward" magic, version, HyperCore recipient, destination dex) selects the perps balance (dex 0) or spot (uint32 max). Fast Transfer (finality threshold 1000) is the default. Fees: 1 bp + 0.20 USDC forwarding + dynamic gas (e.g. ~0.217 USDC on 10 USDC) — [Circle: Solana→HyperCore](https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore.md)
- **Forwarding is not supported for withdrawals to Solana.** New HyperCore accounts pay a 1 USDC activation fee — [Circle CCTP on HyperCore (search summary)](https://developers.circle.com/cctp/concepts/cctp-on-hypercore)
- Native USDC and CCTP v2 launched on HyperEVM in Sept 2025, and HyperCore deposits followed — [The Block](https://www.theblock.co/news/markets/2025-09-16-circle-launches-usdc-natively-on-hyperliquid-370946)
- Legacy Bridge2 (Arbitrum): 5 USDC min (less is lost), <1 min deposit, 3–4 min withdrawal signed by validators. The docs now say CCTP is preferred and the legacy bridge is deprecated — [Bridge2](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/bridge2)

### Inferences
- HL→Solana return path: likely HyperCore → HyperEVM (spot send to the system address/CoreDepositWallet) → CCTP v2 `depositForBurn` on HyperEVM to Solana domain 5 → `receiveMessage` on Solana. That is a two-step, multi-transaction user flow. Trust: Circle attestation plus Hyperliquid validators for the Core↔EVM link.
- Builder fees accrue to the **builder's Hyperliquid account**, not Solana. Funding the Solana vault's share requires a periodic CCTP sweep by the app (a custodial step for the app treasury, not for users).
- `userFunding` gives exactly the per-hour USDC amounts a user paid per coin. That is the natural data source for a 24h reimbursement on xyz markets, but it is an **API served by Hyperliquid nodes**, not a proof.
- The HIP-3 deployer (trade.xyz) can halt and settle at mark, change funding multipliers (up to 10×), and set interest rates. A vault reimbursing "funding up to a cap" is exposed to deployer-set funding spikes. The cap must be absolute (USD or bps) rather than proportional.

### Gaps
- Exact funding cap: the fetched summary says 0.5%/h, while older docs (from memory) said 4%/h. Confirm on the page.
- Agent wallet withdraw/transfer permissions. Not explicit on the fetched page.
- HyperCore→Solana withdrawal specifics, timing and fees. Not documented in the fetched Circle page.
- trade.xyz primary docs (oracle sources, off-hours mode, deployer key security, sub-deployers). Not reached.
- `userFunding` pagination and row limits. Not documented on the page.

## 3. Bringing Hyperliquid facts onto Solana: options and trust models (2026)

### Takeaway
I found no production "light client" or zk proof of HyperCore state verifiable on Solana. Realistic options, from simplest to most decentralized:
1. A trusted keeper or relayer posting signed `userFunding` totals (ed25519 or secp256k1 sig-verify on Solana), ideally with an optimistic challenge window and a per-user/per-epoch cap.
2. HyperEVM read precompiles plus a HyperEVM contract that emits a message via Wormhole (HyperEVM is a Wormhole chain), verified on Solana by Wormhole guardian VAAs. This moves trust to Hyperliquid validators plus 13/19 Wormhole guardians. It is still unclear whether the precompiles expose cumulative funding paid.
3. Oracle networks: I found no Pyth, Switchboard or Chainlink feed publishing per-user Hyperliquid funding. Market-level funding rates could in principle be pushed by Switchboard custom feeds or Pyth Pro, but nothing productized was found.

### Cited Findings
- HyperEVM exposes HyperCore state via **read precompiles** starting at `0x…0800` (perp positions, spot balances, vault equity, staking, oracle prices, L1 block number). Values match the latest HyperCore state when the EVM block is built. The CoreWriter system contract is the write lane — [Hyperliquid docs: Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore); [Chainstack guide](https://chainstack.com/hyperliquid-hyperevm-precompiles-corewriter-bridge/); [QuickNode guide](https://www.quicknode.com/guides/hyperliquid/read-hypercore-oracle-prices-in-hyperevm)
- HyperEVM has been live on Wormhole since Aug 2025, and NTT can link HyperEVM ERC20s to HyperCore spot tokens. Wormhole flags the Hyperliquid integration as **experimental because Hyperliquid node software is not open source** — [Wormhole blog](https://wormhole.com/blog/hyperliquids-hyperevm-is-now-live-on-wormhole); [Wormhole NTT deploy to Hyperliquid](https://docs.wormhole.com/products/token-transfers/native-token-transfers/guides/deploy-to-hyperliquid/)
- Wormhole Queries: guardian-attested reads of contract state, initially for EVM chains. Docs describe it as closed beta. RedStone used Queries to bring feeds to Solana (May 2025) — [Wormhole Queries overview](https://wormhole.com/docs/products/queries/overview/); [RedStone on Solana via Queries](https://wormhole.com/blog/redstone-price-feeds-are-now-live-on-solana-powered-by-wormhole-queries)
- LayerZero lzRead needs ReadLib1002 and DVNs with archival access and is documented for EVM. I found no evidence of lzRead on Solana. LayerZero has a Hyperliquid developer section focused on HyperCore/HyperEVM token linking — [lzRead overview](https://docs.layerzero.network/v2/developers/evm/lzread/overview.md); [LayerZero Hyperliquid concepts](https://docs.layerzero.network/v2/developers/hyperliquid/hyperliquid-concepts)
- CCTP v2 hooks (`depositForBurnWithHook`) carry arbitrary hook data with a USDC transfer. On the Solana→HyperCore route, Circle uses this for forwarding — [Circle: Solana→HyperCore](https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore.md)
- Pyth's HIP-3 relayer pushes prices **into** Hyperliquid (not out to Solana) — [Pyth HIP-3 service](https://docs.pyth.network/price-feeds/hip-3-service)
- I found no Pyth, Switchboard or Chainlink product publishing Hyperliquid per-user funding or HIP-3 funding rates to Solana. A 2025 hackathon deck built HIP-3 funding-rate markets from Pyth feeds, but that is the reverse direction and only a pitch — [TheBasis deck (low quality)](https://docs.google.com/presentation/d/1MvRCeyUBzeRJ6DCCC9WqbwR3CsVETPcDPBcgm2G8lk8/htmlpresent)

### Inferences
- **Recommended for a hackathon:** a keeper (Cloudflare Worker) queries `userFunding` for the registered HL address over [open, open+24h]. It signs `{user_solana, hl_address, coin, window, total_usdc_paid, position_id}` with an ed25519 key whose pubkey is stored in the vault config. The Solana program verifies via the Ed25519 sig-verify precompile and instruction introspection, then enqueues the claim. After a challenge window (e.g. 24–72h) in which a guardian or anyone with a bond can dispute, the claim pays min(claim, cap). Bound losses with a per-claim cap, per-epoch global cap, and a vault-level circuit breaker. Trust: the keeper key plus the Hyperliquid API's honesty.
- **Binding HL address to the user:** the user signs a message with their EVM (HL) key binding it to their Solana pubkey, and the vault verifies it with the secp256k1 recover syscall. Privy can provide both an EVM and a Solana embedded wallet. This blocks a claimant from pointing at someone else's HL funding.
- **More decentralized:** a HyperEVM contract reads position state via precompiles and publishes via Wormhole to Solana. Funding *paid* is not obviously exposed by precompiles (see Gaps), so this may only prove position existence and size. Funding would then be computed from market-level rates, which also need attestation.
- zk/light-client: HyperBFT is not open source (per Wormhole's caveat), so no light client is practical in 2026.

### Gaps
- Whether HyperEVM precompiles expose cumulative funding or per-position funding paid (the L1Read.sol struct layout was not reached).
- Current Wormhole guardian count/threshold, and whether Queries supports HyperEVM. Not confirmed.
- Switchboard On-Demand custom feeds could fetch the HL API through an oracle network (Switchboard supports arbitrary HTTP jobs). I did not fetch Switchboard docs in this pass, so the writer should treat this as a plausible but unverified option.

## 4. Native Solana stock perps / tokenized stocks (to avoid cross-chain)

### Takeaway
Yes, partially. Jupiter itself runs "Beta" orderbook perps on Solana via the GUM engine, including tokenized-stock markets (SPCX, SNDK, SKHYNIX) with hourly funding and Chainlink stock prices. They are early release (size caps, no TP/SL, 69 JUP stake gate) and the list does not include AAPL/MSFT/NVDA/TSLA in the sources found. Other Solana venues list equity perps (Phoenix ~29, Backpack, Solayer, Drift announced). xStocks spot tokens are on Solana.

### Cited Findings
- Jupiter Beta markets: single Solana transactions signed by the user, relayed to **GUM's orderbook engine**, matched, and the fill is pushed back. **Stock prices come from Chainlink oracles.** Funding is hourly on the hour (UTC). Early release: capped sizes, no TP/SL, ≥69 JUP staked for access. Markets listed: JUP, HYPE, ZEC, SPCX, SNDK, SKHYNIX (BNB and NEAR also seen) — [Technical reference](https://docs.jup.ag/user-docs/trade/perps/technical-reference); [Jupiter Perps FAQ](https://docs.jup.ag/user-docs/trade/perps/faq); [Solana Compass](https://solanacompass.com/news/jupiter-perps-adds-six-markets-including-tokenized-spacex-hype-and-zec-via-gum-orderbook)
- Phoenix listed ~29 equity perp markets as of late Aug 2026. Backpack launched four equity perps with real US shares as collateral. Solayer Margin Trade (June 3, 2026) includes equity-index contracts. Drift announced equity perps in Feb 2026, and I found no go-live confirmation — [search summary: Solana Compass, Bitcoin Street Journal](https://solanacompass.com/news/backpack-exchange-launches-four-equity-perpetuals-and-real-us-shares-as-cross-asset-collateral); [Drift announcement report](https://thebitcoinstreetjournal.com/drift-protocol-announces-upcoming-equity-perpetuals-on-solana)
- xStocks (640+ stocks/ETFs) are integrated by Arbital, and Kamino accepts xStocks as collateral. Jupiter, Securitize and Jump launched a tokenized equity stack on Solana (May 2026, spot) — [Solana Compass: Arbital](https://solanacompass.com/news/arbital-opens-to-the-public-on-solana-after-135b-in-private-volume); [DEXTools](https://www.dextools.io/news/jupiter-securitize-jump-tokenized-equities-solana)
- Messari: the Shad–Johnson Accord effectively bars single-stock perps for US retail (analyst view) — [Messari equity perps report](https://messari.io/report/equity-perpetuals-landscape-report)

### Inferences
- Jupiter Beta stock perps would keep the whole flow on Solana and under one venue. However, GUM is an off-chain matching engine. Whether funding payments and positions are recorded in Solana accounts readable by the vault program (as with JLP markets) is unknown. It may share HL's attestation problem in a milder form.
- Spot xStocks are not perps, but could back a "leveraged" product via Kamino. That is out of scope.

### Gaps
- Whether Jupiter Beta/GUM has on-chain position and funding state, and whether there is an integrator path. Not found.
- Phoenix equity perps on-chain state layout and which tickers. Not verified from primary docs.

## 5. Known incidents and risks

### Takeaway
The biggest 2026 Solana event was the Drift exploit (Apr 1, 2026, ~$200–285M), via Security Council/multisig takeover using durable nonces. That is an admin-key and process failure, not a math bug, and it matters for any vault's upgrade and admin keys. Hyperliquid's recurring risk is HLP absorbing manipulated thin markets (JELLY Mar 2025, POPCAT Nov 2025, FARTCOIN Apr 2026). HIP-3 stock perps have had oracle and price anomalies (SK hynix, Jul 27, 2026, reimbursed by trade.xyz). Jupiter Perps' main historical issues are oracle congestion (Mar 2024) and keeper latency. JLP exposure to Drift was reported but denied by Jupiter.

### Cited Findings
- Drift exploited Apr 1, 2026 for at least $200M (estimates up to ~$285M, 31 withdrawals in 12 min). Drift cited a "novel attack involving durable nonces" leading to Security Council takeover, while others cite compromised multisig signers and pre-signed transactions. DPRK attribution is suspected, not confirmed — [The Block](https://www.theblock.co/news/regulation/2026-04-01-solana-trading-platform-drift-exploited-at-least-200-million-396107); [Crypto Times](https://www.cryptotimes.io/2026/04/03/285m-gone-in-12-minutes-how-a-fake-token-and-stolen-keys-gutted-drift-protocol/)
- Reports that ~42.7M JLP (~$159M) was involved conflict with Jupiter's statement that it was "not affected" and that JLP is fully backed — [CoinMarketCap story](https://coinmarketcap.com/top-stories/69cdcedbba76c938030ee217/) (conflicting, low confidence)
- HLP manipulation incidents: JELLYJELLY (Mar 2025, delisted, loss figures disputed), POPCAT (Nov 2025, ~$4.5–4.9M HLP loss via spoofing and leverage, no protocol bug), FARTCOIN (Apr 2026, ~$1.5M daily drawdown, ADL triggered, secondary reports only). HLP TVL fell from $603.9M (Sep 2025) to ~$268.6M (Jun 2026) — [The Block JELLY](https://www.theblock.co/amp/post/348314/hyperliquid-delists-jellyjelly-memecoin-amid-whale-manipulation-fiasco); [Cointelegraph POPCAT](https://cointelegraph.com/news/hyperliquid-hlp-popcat-attack-3m-wipeout); [Forklog FARTCOIN](https://forklog.com/en/unknown-attackers-exploit-hyperliquid-storage-via-fartcoin-pump/amp); [CoinGecko HLP analysis](https://www.coingecko.com/learn/hyperliquid-hlp-vault-analysis)
- trade.xyz SK hynix perp (Jul 27, 2026): a thin Korean pre-market trade relayed by the oracle moved mark from $1,127.90 to $917.25 and triggered liquidations. trade.xyz said the oracle worked as designed and reimbursed eligible traders — [Cointelegraph](https://cointelegraph.com/markets/trade-xyz-sk-hynix-perp-liquidations-price-anomaly). Galaxy also analyzed trade.xyz oracle liquidations — [Galaxy](https://www.galaxy.com/insights/research/hyperliquid-tradexyz-oracle-liquidations)
- Hyperdrive (an HL ecosystem protocol) lost $782K to a smart contract exploit (2025) — [The Block](https://www.theblock.co/amp/post/372662/hyperliquid-based-hyperdrive-loses-782000-after-smart-contract-exploit)
- Jupiter Perps: Mar 2024 trading problems blamed on oracle "congestion" [DATED]. A sec3 keeper audit found a medium issue (unremovable requests degrading the keeper), since resolved — [CoinDesk](https://hotfix.coindesk.com/tech/2024/03/05/jupiters-perpetual-crypto-trading-falters-as-bitcoin-hits-record); [sec3 audit](https://docs.jup.ag/assets/files/sec3_perpetual_audit_report-cfbe25c6ce179ab95a84c2ffe93b5ac5.pdf)
- CCTP route footgun: a wrong `mintRecipient`/`destinationCaller` on Solana→HyperCore means funds are permanently stuck — [Circle](https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore.md)
- HIP-3 structural risks: deployer halt-and-settle at mark, a deployer-key compromise is slashable but slashed stake is burned (no user compensation), validators can disable quote assets — [HIP-3](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals)

### Inferences
- Funding-vault-specific attack: wash trading to farm reimbursements. A user opens opposite positions (long on one account, short on another, or across venues) so that one side pays funding the vault reimburses while the other side receives it, netting a profit up to the cap. Mitigations: reimburse only net cost per verified identity, require a minimum hold time, cap per user, and deny reimbursement when the same identity holds offsetting positions. Thin HIP-3 markets with deployer-boosted funding multipliers amplify this risk.
- Admin-key lessons from Drift: use timelocked upgrades, avoid durable-nonce pre-signing for admin actions, and put the vault's signer keys (keeper attestation key, upgrade authority) in a multisig with a timelock.

### Gaps
- No primary Hyperliquid postmortem for the April 2026 FARTCOIN event was found.
- I found no reports of a 2026 bridge exploit specific to CCTP or the Wormhole HyperEVM route.
- The Drift root cause is still disputed across sources.
