# Security of off-chain and signing components for a Solana funding vault (keepers, payouts, oracles, fee collection, wallet/session signing)

Research date: 2026-11-29. Research was limited to about 15 tool calls, so several areas rely on vendor docs and secondary sources. Gaps are flagged in each section. "Inferences" are the researcher's reasoning, not sourced facts.

## 1. Payout distribution patterns and bounding keeper-key compromise

### Takeaway
A merkle-root claim distributor (the Jito/Saber pattern) puts hard on-chain ceilings on any distribution: `max_total_claim`, `max_num_nodes`, a funded vault, and a time-gated clawback. That is a natural fit for epoch-based funding refunds. The trust that remains is in whoever publishes the root, and the code reviewed does not validate the caps. The vault program itself has to supply per-epoch caps, delays, and co-signing.

### Cited Findings
- Jito's distributor is "a program for distributing tokens efficiently via uploading a Merkle root" and supports unlocked plus linearly vesting tokens. Users claim and tokens move from a source vault to the claimant's ATA, which is created if it is missing. — [jito-foundation/distributor](https://github.com/jito-foundation/distributor)
- Distributor state fields: `root`, `mint`, `token_vault`, `max_total_claim`, `max_num_nodes`, `total_amount_claimed`, `num_nodes_claimed`, `start_ts`, `end_ts`, `clawback_start_ts`, `clawback_receiver`, `admin`, `clawed_back`, `version`. — [new_distributor.rs](https://raw.githubusercontent.com/jito-foundation/distributor/master/programs/merkle-distributor/src/instructions/new_distributor.rs)
- `max_total_claim` and `max_num_nodes` are stored as given with no validation. The doc comment says the vault should be seeded with `max_total_claim` tokens afterwards. Clawback must start after vesting ends plus at least one day (`InsufficientClawbackDelay`), and all timestamps must be in the future. `clawback_receiver` only has to be a token account of the same mint, with no owner check. `admin` is just the signer at creation. — [new_distributor.rs](https://raw.githubusercontent.com/jito-foundation/distributor/master/programs/merkle-distributor/src/instructions/new_distributor.rs)
- The PDA seeds are `[b"MerkleDistributor", mint, version]` with `init`, so each (mint, version) pair is a separate distributor. This maps naturally to one distributor per epoch. — [new_distributor.rs](https://raw.githubusercontent.com/jito-foundation/distributor/master/programs/merkle-distributor/src/instructions/new_distributor.rs)
- The repo has an `audit/` directory, but its contents were not reviewed. — [jito-foundation/distributor](https://github.com/jito-foundation/distributor)
- Pyth's guidance for derivatives protocols recommends "exposure limits per trade, per block, and per market" and pausing when inputs degrade. The same principle applies to payout outflows. — [Pyth best practices](https://docs.pyth.network/price-feeds/best-practices)

### Inferences
- **Epoch merkle model (recommended).** The keeper computes per-user owed amounts off-chain for epoch N and publishes a root to a per-epoch distributor. The vault program moves at most `min(epoch_cap, builder_fee_revenue_for_epoch)` into that distributor's token vault. Users (or a sponsored crank) claim. If the keeper key is stolen, the loss is bounded by one epoch's cap, not the whole vault.
- **Controls the vault program should add, since the distributor doesn't validate them:**
  - Enforce `max_total_claim <= epoch_cap` and a per-leaf cap (for example, the 24h-coverage cap per position) on-chain.
  - Add a timelock or optimistic challenge window between root posting and claim start (for example, 6 to 24h), with a guardian or multisig able to veto the root during that window.
  - Have a multisig such as Squads co-sign roots above a threshold.
  - Use a separate admin and clawback receiver controlled by a multisig.
- **Per-user direct transfers** (keeper signs N transfers) are simpler but give the keeper a live outflow authority. If used, they need an on-chain rate limiter (per-epoch outflow counter, per-recipient cap, cooldown), and the keeper should only be able to pay addresses that hold a verified position record. Tightly bounded direct transfers may suit a hackathon better than a merkle pipeline.
- **Publish the leaf data** (user, position id, funding paid, cap applied) so anyone can recompute the root. That makes the optimistic challenge meaningful.

### Gaps
- Did not review Saber's merkle-distributor or the Jito audit report contents.
- Found no primary source documenting an optimistic-challenge payout design on Solana specifically.

## 2. Keeper/relayer key management (KMS/MPC/TEE, rotation, separation, Cloudflare Workers)

### Takeaway
Managed TEE signers with policy engines (Turnkey, Privy server wallets/authorization keys) let a keeper sign without holding raw keys. They can enforce program, amount, and recipient allowlists inside the enclave, which bounds damage even if the Worker is compromised. Cloudflare Worker secrets are encrypted at rest but are delivered to code as plain env values, so any raw key placed there is exposed to anyone who can deploy code or exploit the Worker.

### Cited Findings
- Turnkey's policy engine "runs entirely inside a TEE". It evaluates Solana program IDs, account lists, token mints, compute budget configuration, address lookup table usage, and SPL transfers before signing. — [Turnkey Solana policy engine blog](https://www.turnkey.com/blog/introducing-solana-policy-engine)
- Turnkey's example policy allows a single System transfer of at most 10,000,000 lamports between a specific sender and recipient. Turnkey warns that root quorum authorization can bypass policies, so policies should be tested with a non-root user. — [Turnkey Solana policy examples](https://docs.turnkey.com/features/policies/examples/solana)
- Turnkey's delegated access docs say to define policies that strictly limit what the delegated user can sign. A delegated user that can create policies can grant itself broader access. — [Turnkey delegated access](https://docs.turnkey.com/features/policies/delegated-access/overview)
- Turnkey runs on AWS Nitro Enclaves, with a separate parser enclave for transaction metadata. — [AWS Web3 blog](https://aws.amazon.com/blogs/web3/building-secure-verifiable-blockchain-key-management-on-aws-nitro-enclaves-at-turnkey)
- Kora's signer config supports `memory` signers (raw key from the `KORA_PRIVATE_KEY` env var) for local use. For production it recommends managed signers: Turnkey, HashiCorp Vault, Openfort, or Privy. — [QuickNode Kora guide](https://www.quicknode.com/guides/solana-development/transactions/kora)
- Cloudflare Worker secrets are "encrypted text values" bound to a Worker and exposed via `env` / `process.env`. To the Worker, "a secret and an environment variable look the same." Values can't be read back in Wrangler or the dashboard after they're set. — [Cloudflare Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- Two Cloudflare pitfalls: deploying a `var` with the same name as a secret silently replaces and deletes the secret, and `vars` are not encrypted. Don't commit `.dev.vars` or `.env`. — [Cloudflare Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- Cloudflare Secrets Store (beta at launch) is account-level. It wraps data keys with a key-encryption key, provides RBAC, and requires two permission checks to bind a secret to a Worker. — [Cloudflare Secrets Store blog](https://blog.cloudflare.com/secrets-store-beta/)

### Inferences
- **Keep keys separate by role:**
  - (a) Fee-payer key: SOL only, small float, auto-topped-up.
  - (b) Keeper/root-publisher key: can only call `post_root` / `crank` on the vault program.
  - (c) Vault admin and upgrade authority: Squads multisig, never on Workers.
  - (d) Privy authorization key for session signers.
  A single compromise should never span more than one of these roles.
- **On Workers, avoid raw ed25519 keys for anything with outflow authority.** If the keeper must hold a raw key, the on-chain program caps are the real control. Prefer calling a TEE signer (Turnkey or a Privy server wallet) whose policy only allows the vault program's `post_root` instruction.
- Anyone with deploy rights to the Cloudflare account effectively holds every Worker secret. That calls for scoped API tokens, 2FA/SSO, and audit-log review of Wrangler deploys.
- **Rotation:** design on-chain keeper and fee-payer pubkeys to be multisig-updatable without a program upgrade, and rehearse a rotation.

### Gaps
- Did not confirm Fireblocks Solana policy specifics, or whether Cloudflare offers any HSM/KMS-backed signing primitive for Workers. No source found.

## 3. Oracle risks (manipulation, staleness, Pyth pull usage, exploit lessons)

### Takeaway
On Solana, the biggest oracle failures come from not validating the oracle account itself (Loopscale 2025) and from pricing thin assets off manipulable markets (Mango 2022). For a funding-refund keeper, the main "oracle" is Jupiter Perps on-chain position and borrow-fee state, plus possibly the Hyperliquid API. Treat both as untrusted inputs: cross-check them, cap them, and make them reproducible.

### Cited Findings
- **Loopscale (2025-04-26).** About $5.8M was lost (about 12% of TVL) after an attacker manipulated how Loopscale priced RateX PT collateral. — [Blockworks](https://blockworks.co/news/loopscale-loss-oracle-attack); [The Block](https://www.theblock.co/post/352083/solana-defi-protocol-loopscale-hit-with-5-8-million-exploit-two-weeks-after-launch)
- Halborn calls the Loopscale bug a price oracle issue in the smart contracts. Reporting says the pricing logic did not properly validate an `oracle_account` taken from remaining accounts. Rekt notes that an audit had flagged oracle validation before launch. — [Halborn](https://www.halborn.com/blog/post/explained-the-loopscale-hack-april-2025); [rekt.news](https://rekt.news/loopscale-rekt)
- Loopscale's funds were returned after a 10% bounty agreement. Sources disagree on how much was returned and when. — [Cointelegraph](https://cointelegraph.com/news/loopscale-recovers-funds-after-defi-exploit-hacker-negotiations); [rekt.news](https://rekt.news/loopscale-rekt)
- **Mango Markets (2022-10-11).** Eisenberg used about $5M USDC across two accounts to open offsetting MNGO-PERP positions, inflated the MNGO price, and borrowed about $110M against the inflated collateral. — [TRM Labs](https://www.trmlabs.com/resources/blog/breaking-federal-judge-overturns-all-criminal-convictions-in-mango-markets-case-against-avraham-eisenberg); [Decrypt](https://decrypt.co/322183/mango-markets-attacker-conviction-overturned-why?amp=1&rand=52368)
- His criminal convictions were vacated on 2025-05-23 (venue and falsity grounds). Prosecutors appealed, and SEC/CFTC civil cases continue. — [The Block](https://www.theblock.co/post/355666); [Cointelegraph](https://cointelegraph.com/news/judge-overturns-avraham-eisenberg-fraud-convictions-mango-markets); [DL News](https://www.dlnews.com/articles/defi/prosecutors-appeal-acquittal-of-mango-markets-exploiter/)
- Pyth says verification does not check age, so integrators must enforce their own staleness threshold. Latency-sensitive protocols should use a threshold of "a few seconds". — [Pyth best practices](https://docs.pyth.network/price-feeds/best-practices)
- **Adversarial selection in the pull model:** submitters choose which signed update to include. Pyth's guidance is to enforce timestamp ordering and staleness on-chain and to assume adversaries see price moves first. — [Pyth best practices](https://docs.pyth.network/price-feeds/best-practices)
- A wide confidence interval relative to price signals that venues disagree. Pyth's suggestions:
  - Use the EMA price.
  - Pause when `conf/price` exceeds a threshold.
  - Use the confidence bounds as spreads.
  - Add delayed settlement or minimum hold times to block same-block open and close.
  — [Pyth best practices](https://docs.pyth.network/price-feeds/best-practices)
- On Solana, Pyth prices are posted to ephemeral price-update accounts or persistent price-feed PDAs, both using `PriceUpdateV2` from `pyth-solana-receiver-sdk`. — [Pyth llms core doc](https://docs.pyth.network/llms-price-feeds-core.txt)
- Community guides use example thresholds such as confidence above 2% of price or staleness above 30s. These are examples, not Pyth recommendations. — [sendaifun Pyth skill](https://skills.sh/sendaifun/skills/pyth); [security-focused integration guide (2026)](https://rya-sge.github.io/access-denied/2026/03/13/pyth-integration-security/)
- Hylo's open-source Rust checks both publish time against the clock and the slot interval. It is a reference for on-chain Pyth checks. — [hylo-core pyth.rs](https://docs.rs/crate/hylo-core/0.4.0/source/src/pyth.rs)

### Inferences
- **Abuse vectors for funding refunds:**
  - **Sybil/wash positions:** users open many positions purely to harvest 24h of refunded funding/borrow.
  - **Inflated borrow fees** during spikes in Jupiter pool utilization.
  - **Open/close churn** to repeatedly restart the 24h window.
  Mitigations:
  - Cap refunds per wallet and per epoch.
  - Require a minimum position duration or size.
  - Cap refunds at a fraction of the builder fee actually paid by that position, which makes the refund self-funding and removes the profit motive.
  - Rate-limit new positions per wallet.
- **Keeper input validation:**
  - Read Jupiter Perps position and custody accounts at a finalized commitment.
  - Verify the account owner is the Jupiter Perps program ID (the Loopscale lesson: never trust an account just because it was passed in).
  - Cross-check against a second RPC.
  - If Hyperliquid API data is used, treat it as advisory only (off-chain, unauthenticated) and never as the sole basis for a payout.
- Prices matter only if refunds are converted between tokens. If so, apply the Pyth staleness and confidence checks on-chain at conversion time.

### Gaps
- Did not find a published Loopscale post-mortem from the team itself.
- Did not review Jupiter Perps' own oracle design (Edge/Chainlink/Pyth mix) or borrow-fee computation docs.

## 4. Sponsored fee-payer risks on Solana and validating user-built transactions

### Takeaway
A fee payer is a writable signer, so its SOL (and any token accounts it owns) is exposed to every instruction it co-signs. The safe pattern is the one Kora implements: the server builds or strictly parses the transaction, the program allowlist is minimal, the fee payer appears in no instruction account list as source or authority, lamports and signatures are capped, durable nonces are disabled, and every wallet is rate-limited. The fee-payer key should hold only a small SOL float.

### Cited Findings
- Kora validates every transaction against configured rules before co-signing as fee payer, then returns it for submission. — [Solana Kora docs](https://solana.com/docs/tools/kora/getting-started); [QuickNode Kora guide](https://www.quicknode.com/guides/solana-development/transactions/kora)
- Kora's security knobs:
  - `max_allowed_lamports` (fee cap per transaction, "protects against expensive transactions or bugs that could drain your fee payer")
  - `max_signatures`
  - `allowed_programs` ("only include programs your application legitimately needs")
  - `allowed_tokens`
  - `disallowed_accounts`
  - `allow_durable_transactions = false`
  - blocked Token-2022 mint and account extensions
  - global `rate_limit`
  - per-wallet `usage_limit` (Redis-backed, with a `fallback_if_unavailable` flag)
  — [QuickNode Kora guide](https://www.quicknode.com/guides/solana-development/transactions/kora)
- Kora's `fee_payer_policy` has per-instruction toggles: System transfer/assign/create_account/allocate, nonce ops, and SPL/Token-2022 transfer/burn/close/approve/set_authority and others. The tutorial enables all of them. Production should disable everything except what is needed, especially any instruction where the fee payer is the source or authority. — [QuickNode Kora guide](https://www.quicknode.com/guides/solana-development/transactions/kora)
- Kora warns that only specific versions are audited (v2.0.3 commit `8c592591`, solana-keychain `475beb7c`). Later commits are unaudited. Fee-payer balance should be monitored with threshold alerts. — [QuickNode Kora guide](https://www.quicknode.com/guides/solana-development/transactions/kora)
- Solana's partial-signing docs say the fee payer is part of the signed message, so a sponsor must be set before the user signs. A coordinator should never accept an arbitrary public key and append it. — [Solana partial signing docs](https://solana.com/docs/core/transactions/partial-signing)
- Solana documents native fee sponsorship and fee abstraction patterns. — [Solana fee abstraction](https://solana.com/docs/payments/send-payments/payment-processing/fee-abstraction); [Solana cookbook fee sponsorship](https://solana.com/developers/cookbook/transactions/fee-sponsorship.md)
- OtterSec's multisig write-up warns that a malicious fee payer combined with durable nonces can trick signers. Signers should check whether they are the fee payer. — [OtterSec multisig security](https://osec.io/blog/multisig-security)
- A co-signer that validates transaction structure but not the exact bytes can be tricked into signing transactions with appended drain instructions. This comes from an unreviewed blog post about x402, so treat it as a lead. — [x402 partial-signing injection](https://daxblogv2.pages.dev/blog/x402_partial_signing_injection/print)
- Attackers can raise fee-market costs on specific accounts to grief a protocol (localized fee-market DoS). This is a secondary source. — [DEV Community](https://dev.to/ohmygod/localized-dos-on-solana-how-attackers-weaponize-fee-markets-to-grief-individual-protocols-for-50po)

### Inferences
- **Validation checklist before the fee payer co-signs:**
  1. The fee payer is account index 0 and appears in no instruction as a writable non-fee account, transfer source, token authority, or close destination.
  2. Every program ID is on the allowlist (Jupiter Perps, ComputeBudget, ATA, Token, the vault program).
  3. ComputeBudget limits are capped (CU limit and priority fee in micro-lamports times CU, below a ceiling).
  4. No durable nonce advance instruction.
  5. Any account-creation rent paid by the fee payer is capped, or rent is paid by the user.
  6. Address lookup tables are resolved and the resolved accounts are re-checked.
  7. Simulate and confirm the fee payer's balance delta is at most the expected fee.
  8. Per-user and global sponsorship budgets are tracked in Durable Objects.
- **Prefer server-built transactions** (backend composes the Jupiter Perps instructions, user signs) over accepting arbitrary user-built transactions.
- **Rent-drain griefing:** if the fee payer funds ATAs or position accounts that users can later close to themselves, users profit from the rent. Make users the rent payer, or require the close destination to equal the fee payer.

### Gaps
- Could not fetch the official Kora configuration reference (HTTP 429). Option names come from the QuickNode guide.
- Found no published audit finding specifically about fee-payer rent drain.

## 5. Privy embedded wallet security model and session signers (2026)

### Takeaway
Privy wallets are 2-of-2 Shamir-split keys reconstructed only inside AWS Nitro Enclaves. Session signers (an app-held P-256 authorization key added as a wallet signer) let the backend sign without the user present, but only within policies enforced in the enclave, and signers cannot change owners or policies or export keys. If the backend is compromised, the attacker gets exactly the policy scope, so the policy (program allowlist, instruction and amount limits, destination limits) is the main control.

### Cited Findings
- Each key is generated in a TEE and split via Shamir Secret Sharing into an enclave share (sealed to Nitro hardware) and an auth share (released only on user authentication). Both are required. The key is reconstructed transiently in the TEE and wiped after signing. — [Privy security FAQs](https://docs.privy.io/security/security-faqs)
- Nitro attestation verifies the enclave's measured boot state. Enclave code changes go through multi-party review, signed builds, and staged rollout. Audits run quarterly, and Privy runs a bug bounty and a 24/7 on-call team. — [Privy security FAQs](https://docs.privy.io/security/security-faqs)
- Privy says it cannot unilaterally sign or retrieve usable keys. Session/agent signers let a developer's server sign "within policy constraints" without per-transaction approval, meaning signing authority is shared with the backend. — [Privy security FAQs](https://docs.privy.io/security/security-faqs)
- Users can export keys (standard ed25519 on Solana), and addresses stay the same after export. — [Privy security FAQs](https://docs.privy.io/security/security-faqs)
- Authorization signatures and policies are verified inside the enclave before signing. Requests can require a signature by a P-256 authorization key whose private key Privy never sees. — [Privy architecture](https://docs.privy.io/guide/security/architecture); [Privy authenticated signers](https://docs.privy.io/guide/security/authentication/authenticated-signers)
- Server-side features (policies, multiple signers) require TEE-migrated wallets. Older on-device wallets do not support them. — [Privy TEE migration guide](https://docs.privy.io/recipes/tee-wallet-migration-guide)
- Owners (user, authorization key, or key quorum) have full control: update, transfer ownership, export, delete. Signers have scoped permissions under policies and "cannot update a wallet's owner, signers, or policies" or export the key. — [Privy authorization keys overview](https://docs.privy.io/controls/authorization-keys/overview)
- Signers support offline actions such as limit orders, recurring actions, and delegation, and policies can be scoped per signer. — [Privy signers overview](https://docs.privy.io/wallets/using-wallets/signers/overview)
- **Policy engine:**
  - Rules have a `method`, `conditions`, and an `ALLOW`/`DENY` action. DENY wins, and the default is deny.
  - Solana condition sources:
    - `solana_program_instruction.programId`
    - `solana_instruction_data`, decoded through an Anchor IDL of v0.30 or later. Privy ignores the IDL's address, so it must be paired with a programId condition.
    - `solana_system_program_instruction`: `Transfer.to`, `from`, `lamports`
    - `solana_token_program_instruction`: Transfer/TransferChecked source, destination, authority, amount, plus Burn, MintTo, CloseAccount, InitializeAccount3
  - Every instruction in a transaction must be allowed.
  — [Privy policies overview](https://docs.privy.io/controls/policies/overview)

### Inferences
- **Session-signer policy for "wait for dip" orders:**
  - ALLOW only Jupiter Perps program ID instructions such as increase-position request, plus ComputeBudget and ATA.
  - Constrain `instruction_name` and size args via the IDL.
  - DENY all System and SPL `Transfer` and `TransferChecked` unless the destination is a Jupiter Perps custody or escrow account.
  - DENY `exportPrivateKey`, `CloseAccount` to non-user destinations, and `Approve` / `SetAuthority`.
  - With those rules, a backend compromise can still open bad trades (economic loss within size caps), but can't withdraw to an attacker.
- **Residual risk:** trading-based extraction. An attacker controlling the session signer could open oversized or adverse positions, or trade against their own positions on a thin market, which is Mango-style value transfer. Cap the notional per order and per day in the policy where the IDL allows it, and also cap it in the backend.
- Store the Privy authorization key in a KMS/TEE signer, or at least in Secrets Store with tight RBAC. Keep the Privy app secret separate from it. Make sure the user can revoke session signers from the UI.
- If the app is the wallet owner (app-owned wallets) rather than the user, compromise of the owner key equals full custody. Keep user-owned wallets with the app as a signer only.

### Gaps
- Did not retrieve Privy docs on key quorums, signer revocation flows, or explicit guidance on authorization-key storage and compromise response.
- Did not confirm whether Privy policies can express cumulative or rate limits (per day), as opposed to per-transaction conditions.

## 6. Fee collection (builder/integrator fees reaching the vault, reconciliation)

### Takeaway
Jupiter's documented integrator-fee mechanisms are for Swap, Ultra, and the Referral Program. No primary source was found documenting a builder or integrator fee path on Jupiter Perps. The vault's funding source may need to be an app-level fee charged in the app's own transaction (for example, an extra SPL transfer to a vault-owned PDA ATA) rather than a Jupiter-native perps fee. Whichever path is used, the fee destination should be a token account owned by the vault program PDA, not a hot key.

### Cited Findings
- Swap V2: the `feeAccount` can be any SPL token account the integrator controls, and the integrator is responsible for creating and managing it. Jupiter takes 20% of the integrator fee. Adding a referral account disables RFQ routing. — [Jupiter Swap fees](https://developers.jup.ag/docs/swap/fees)
- The Jupiter Referral Program is an open-source on-chain program (`initialize_referral_account`, dashboard-created fee token accounts). Jupiter programs use it to share revenue with integrators. — [Jupiter Referral Program](https://developers.jup.ag/docs/tool-kits/referral-program)
- Older docs give different splits (2.5% of the platform fee, and no referral program required as of January 2025). These are superseded. — [Jupiter legacy adding fees](https://docs.jup.ag/docs/apis/adding-fees)
- Consumer Jupiter Perps referral codes reportedly give only bonus points. This comes from non-official third-party pages. — [third-party help page](https://intercom.help/baagulin/en/articles/15857749-jupiter-perps-referral-code-yip7eu4ylozl-get-20-bonus-points)

### Inferences
- **If a Jupiter-native perps integrator fee exists**, set the fee/referral token account to an ATA whose owner is the vault program PDA, so no off-chain key can redirect fees. Verify on-chain that the account's owner is the PDA before each deployment.
- **If the fee is app-charged**, append an SPL transfer from user to vault PDA ATA in the server-built transaction. Pin the destination in the Privy policy and in the fee-payer validator.
- **Reconciliation:**
  - Each epoch, the keeper computes expected fees from fills (Jupiter Perps events) and compares them to the vault ATA balance delta. Alert on any mismatch above a tolerance.
  - The payout cap for epoch N should derive from fees actually received in epoch N-1, enforced on-chain by reading the vault's accounting state, not taken from keeper input.
- Avoid a separate "sweeper" hot key. If sweeping is needed (for example, from a referral account the program can't own), make the sweep permissionless with a fixed destination.

### Gaps
- No primary source found on whether Jupiter Perps supports integrator or referral fees for third-party frontends as of late 2026. The report writer should flag this as an open product dependency.

## 7. Monitoring and incident response

### Takeaway
Solana monitoring (Hypernative and others) mainly provides alerting. Automated "pause" relies on a pre-authorized guardian or multisig role that the protocol builds into its program. The vault should have a narrowly scoped `pause` authority (pause only, cannot move funds), held by a guardian key plus a multisig, triggered by alerts on outflow rate, root size, fee-payer balance, and oracle anomalies.

### Cited Findings
- Hypernative's Solana coverage includes bridges, internal smart contracts, multisigs, treasury, and tokens. It provides alerting and help configuring monitoring. — [Hypernative Solana blog](https://www.hypernative.io/blog/solana-network-and-projects-building-on-it-are-now-secured-by-hypernative)
- Hypernative integrates with pauser roles, Safe multisigs, and guardian contracts for "pre-authorized defensive actions". Its documented auto-pause examples are EVM. — [Hypernative onchain monitoring](https://hypernative.io/product/onchain-monitoring-automated-response)
- A June 2026 Solana deployment (Tessera) uses threshold alerts on minting activity, with no automated pause mentioned. — [Hypernative Tessera blog](https://www.hypernative.io/insights/blog/tessera-selects-hypernative-to-secure-token-issuance-and-market-liquidity-on-solana)
- In Shift DeFi's setup, alerts feed the protocol's own risk system, which decides whether to trigger an on-chain vault pause. — [Hypernative Shift DeFi](https://www.hypernative.io/insights/blog/shift-defi-adopts-hypernative-to-protect-capital-deployed-across-defi)
- One opinion piece argues that EVM-style pre-confirmation monitoring doesn't translate to Solana, because there is no public mempool. — [DEV Community](https://dev.to/ohmygod/the-solana-mempool-blind-spot-why-evm-style-runtime-monitoring-fails-on-svm-and-how-to-build-1ke6)
- Pyth recommends pausing new positions or using conservative pricing when feeds stall or confidence widens. — [Pyth best practices](https://docs.pyth.network/price-feeds/best-practices)
- Kora recommends fee-payer balance monitoring with threshold alerts. — [QuickNode Kora guide](https://www.quicknode.com/guides/solana-development/transactions/kora)
- Loopscale paused key operations after its exploit, and negotiated a bounty-based return. — [CoinMarketCap Academy](https://coinmarketcap.com/academy/th/article/loopscale-loses-dollar58-million-in-exploit-two-weeks-after-launch-halts-key-operations); [Cointelegraph](https://cointelegraph.com/news/loopscale-recovers-funds-after-defi-exploit-hacker-negotiations)

### Inferences
- Because Solana has no mempool to watch, the delay must be on-chain. A root-challenge window or payout timelock is what turns monitoring into prevention. Without one, alerts only shorten response time after the fact.
- **Alerts to wire up:**
  - Root total above X% of epoch cap.
  - Single leaf above per-user cap.
  - Vault outflow per hour above threshold.
  - Fee-payer SOL below floor or burn rate spiking.
  - Session-signer request volume per user spiking.
  - Builder-fee reconciliation mismatch.
  - Privy policy-denial spikes, which suggest probing.
  - Cloudflare deploys or secret changes outside CI.
- **Runbook:**
  1. Guardian pauses the vault and revokes the keeper pubkey on-chain.
  2. Disable sponsorship in the Durable Object.
  3. Remove session signers via the Privy API.
  4. Rotate the Privy authorization key and fee-payer key.
  5. Publish the incident and a bounty offer, as Loopscale did.
  6. Write a post-mortem.

### Gaps
- Did not verify Hypernative's Solana-specific auto-response capability, Forta's Solana support status in 2026, or other Solana-native monitors (for example, Range or Sec3 WatchTower).
