# Solana Funding Vault Program: On-Chain Design and Security Pitfalls

Scope: a Solana program that holds stakers' USDC, collects builder/integrator fees, pays capped funding/borrow rebates for the first 24h of each position, and enforces OI caps, a 30% circuit breaker, and a 7-day withdrawal cooldown. Research date: 2026-11-29. Research budget was limited (~20 tool calls), so several items are marked as gaps or unverified.

## 1. Account/PDA layout, authority model, framework choice, token custody, SPL Token vs Token-2022 for USDC

### Takeaway
Use Anchor 1.x, which became stable in April 2026 and now blocks duplicate mutable accounts by default and re-checks owners on reload. Native USDC on Solana is a classic SPL Token mint (EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v) with a Circle freeze authority. That means custody in a PDA-owned token account under the classic Token program, a hard check on the mint address, and a plan for a frozen vault account.

### Cited Findings
- Native USDC on Solana sits at mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`. Circle warns that bridged USDC variants are not issued or supported by Circle — [Circle: USDC on Solana](https://www.circle.com/en/multi-chain-usdc/solana)
- USDC on Solana uses the SPL Token program, and Circle keeps freeze authority. Only secondary sources state this: [Solana glossary (secondary)](https://solana-glossary-two.vercel.app/en/term/usdc-native) and [Phantom token page](https://phantom.com/tokens/solana/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v). Phantom says the contract "gives Circle address-level freeze authority as a compliance mechanism."
- Reported Circle freeze policy: freezes are limited to network-security threats or valid US/French legal orders, plus a reserved right to block addresses tied to illegal activity. The way Circle has applied these powers has been criticised — [CryptoSlate](https://cryptoslate.com/?p=527978)
- Anchor 1.0.0 (changelog anchor dated 2026-04-02):
  - "Passing the same mutable account twice in an instruction now produces a runtime error by default". A `dup` constraint opts out.
  - `.reload()` on an `Account` "now re-validates the owner."
  - `anchor build` checks that the declared program ID matches the keypair.
  - Using raw `AccountInfo` in `#[derive(Accounts)]` now raises a compile warning.
  - On-chain IDL moved to the Program Metadata Program.
  - Source: [Anchor 1.0.0 release notes](https://www.anchor-lang.com/docs/updates/release-notes/1-0-0)
- Anchor changelog entries on duplicate mutable accounts — [Anchor changelog](https://www.anchor-lang.com/docs/updates/changelog):
  - "Disallow duplicate mutable accounts by default… using dup constraint (#3946)"
  - Later narrowed to types that serialize on exit (Account, LazyAccount, InterfaceAccount, Migration; #4202)
  - Extended to `init_if_needed` (#4239)
- Anchor's security-exploits page dates the duplicate-mutable protection to "0.32+". The 0.32.0 release notes don't mention it, so the exact version is unclear. 0.32 did make `anchor verify` use `solana-verify` — [Anchor 0.32.0 notes](https://www.anchor-lang.com/docs/updates/release-notes/0-32-0); [Anchor security exploits mirror](https://www.mintlify.com/solana-foundation/anchor/resources/security-exploits)
- An "Anchor v2 alpha" exists, claiming "Up to 94% smaller binaries, 2.8 to 50.4× fewer CU" — [Anchor v2 docs](https://v2.anchor-lang.com/docs/updates/release-notes/1-0-3/)
- Raydium's 2026-09-09 changelog moved its CPMM program to Anchor 1. This shows major production programs adopting Anchor 1.x in 2026 — [Raydium changelog](https://docs.raydium.io/reference/changelog/2026-09-09-cpmm-anchor-1-and-excess-lamports)
- PDA sharing: "using the same PDA for multiple authority domains opens your program up to the possibility of users accessing data and funds that don't belong to them." The course recommends a separate PDA per authority domain — [Solana course: PDA Sharing](https://solana.com/developers/courses/program-security/pda-sharing)

### Inferences
- **Framework.** Anchor 1.x is the pragmatic choice for a hackathon-to-production vault because it gives secure defaults: discriminators, owner checks, dup-mut blocking, `has_one`, seeds/bump. Pinocchio or native code saves compute units but removes those guardrails. That trade is not worth it for a low-throughput vault, where the expensive operations are deposit, withdraw, and payout. Anchor v2 is alpha and should not be used in production yet.
- **Suggested PDA layout.** Seeds are illustrative; each PDA covers a single authority domain.
  - `Config` `["config"]`: role pubkeys (admin multisig, pauser, param-setter, payer/keeper), parameter values and their hard-coded bounds, paused flags, version.
  - `Vault` `["vault", usdc_mint]`:
    - total_shares, total_assets_tracked, reserved_liabilities, pending_withdraw_assets
    - starting_size or high-water mark for the 30% breaker, breaker_tripped
    - fee accumulators
    - the vault token-account authority bump
  - `VaultAuthority` `["vault_auth", vault]`: signer-only PDA that owns the USDC token account. Keep it separate from the share-mint authority so one domain cannot sign for another.
  - `VaultUsdc`: a token account owned by `VaultAuthority`. Use a PDA token account, not an ATA, so a substitute account cannot be swapped in; store its address in `Vault` and check it with `has_one`.
  - `ShareMint` `["share_mint", vault]`: classic SPL mint with the mint authority set to the PDA and no freeze authority. Share decimals should be greater than or equal to USDC decimals (6) plus an offset (see section 2).
  - `Market` `["market", market_id]`, one per BTC/ETH/SOL (and stock perps if bridged):
    - oi_cap, coverage_cap_per_position, covered_oi_outstanding
    - funding-cost rate cap
    - per-market paused flag
  - `PositionCoverage` `["cover", market, trader, position_id]`: start_ts, covered_until = start_ts + 24h, amount_paid, closed flag. Prevents double-claims and enforces the 24h window.
  - `WithdrawRequest` `["withdraw", vault, staker]`: shares locked, asset value frozen at request time, request_ts, unlock_ts. Allow at most one per staker, as Drift does.
  - `RebateEpoch` / merkle root `["epoch", vault, epoch_id]` plus `ClaimStatus` `["claim", epoch, trader]`, if payouts are batched (see section 7).
- **Mint pinning.** Hard-code the USDC mint as a constant, or store it at init and check it with `constraint = mint.key() == USDC_MINT`. Use `Program<'info, Token>` (classic SPL Token), not the `Interface`/Token-2022 path. Accepting Token-2022 widens the attack surface (transfer hooks, transfer fees, confidential transfers) with no benefit for USDC. This is an inference: no source was found saying Circle will migrate USDC to Token-2022.
- **Freeze risk.** Circle can freeze the vault's USDC token account. The design should document that as an external trust assumption, and should not let a frozen account brick accounting. For example, failed transfers should revert cleanly, and no state should be written before the CPI succeeds.
- **Off-chain fee collection.** The builder/integrator fee from Jupiter Perps and the Hyperliquid builder fee lands in off-chain-controlled wallets, not in this program. A keeper, or the payer role, must deposit fees into the vault through a `deposit_fees` instruction that raises total assets without minting shares. Hyperliquid fees must also be bridged into Solana USDC. Fees therefore can't be proven on-chain, which is a trust assumption the report should disclose.

### Gaps
- No primary Circle or Solana document stating the USDC mint's token program and freeze-authority pubkey was found. Confirm on-chain: `spl-token display EPjF...` should show owner `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`.
- No primary source checked for whether Jupiter Perps integrator fees can be routed directly to a PDA token account, which would let fees go to the vault without a keeper.
- Pinocchio's 2026 status and CU comparisons were not researched.

## 2. Share accounting: inflation/donation attacks, rounding, virtual shares, decimals

### Takeaway
The standard defence is OpenZeppelin's virtual shares/assets plus a decimal offset, combined with rounding in the vault's favour. On Solana the donation vector is real: anyone can SPL-transfer USDC into the vault token account. So the share price should come from internally tracked assets, not `token_account.amount`. Drift's insurance fund also rejects deposits that would mint zero shares.

### Cited Findings
- **The attack.**
  1. An attacker front-runs the first deposit with 1 wei and receives 100% of shares.
  2. The attacker donates at least the victim's deposit amount directly to the vault.
  3. The victim's shares round down: "100/101 rounds down to 0."
  4. The attacker redeems everything.
  - Source: [OpenZeppelin: A Novel Defense Against ERC4626 Inflation Attacks](https://www.openzeppelin.com/news/a-novel-defense-against-erc4626-inflation-attacks)
- **The defence.**
  - "The virtual assets enforce the conversion rate when the vault is empty."
  - The decimal offset "allows to directly tune the profitability of the attack"
  - "The greater the offset, the more an attacker would lose during the attack."
  - Source: [OpenZeppelin blog](https://www.openzeppelin.com/news/a-novel-defense-against-erc4626-inflation-attacks)
- **The maths.**
  - Shares carry offset δ extra decimals, and the exchange rate includes virtual shares 10^δ and virtual assets 1.
  - Without protection, the attacker "only needs u+1 assets" to steal deposit u.
  - The attacker's loss from donating is a₁/(1+a₀). With offset 0, the attacker loses at least the victim's deposit. With offset above 0, the attacker loses "orders of magnitude bigger than the amount of value" that could be stolen.
  - Deposit shares are "rounded towards zero" (in the vault's favour), and fees round up (`Math.Rounding.Ceil`).
  - Source: [OpenZeppelin Contracts 5.x ERC-4626 docs](https://docs.openzeppelin.com/contracts/5.x/erc4626)
- **Cost of the defence.** "The virtual shares capture (a very small) part of the value being accrued to the vault." One developer write-up notes that OZ's `_decimalsOffset()` defaults to 0 and so gives no protection unless overridden. That write-up is secondary — [OpenZeppelin forum discussion](https://forum.openzeppelin.com/t/erc4626-inflation-attack-discussion/41643); [dev.to (secondary)](https://dev.to/ohmygod/securing-erc-4626-vaults-in-production-a-developers-checklist-after-the-sdola-donation-attack-i8h)
- **Recent exploit.** Inflation and donation attacks "still aren't solved." A dev.to post discusses a 2026-era sDOLA/LlamaLend donation exploit. It is secondary and unverified — [dev.to](https://dev.to/ohmygod/erc-4626-vault-inflation-attacks-still-arent-solved-lessons-from-the-sdola-llamalend-exploit-5gmm)
- **Drift (Solana precedent).**
  - Stake is priced in shares, and "Revenue raises the share price… bankruptcy draws lower it."
  - Requests that would mint zero shares fail with `IFDepositMintsZeroShares`.
  - Revenue settlement into the fund is rate-limited: every 3,600s by default, capped at the lesser of 1/10 of the revenue pool or a 1000% APR on the fund balance.
  - Source: [Drift insurance fund staking docs](https://docs.velocity.exchange/insurance-fund/insurance-fund-staking) (note: docs.drift.trade now 307-redirects to docs.velocity.exchange)
- **Ethereum audit precedent.** Zellic rated an ERC-4626 inflation attack on a vault as Critical — [Zellic: Perennial](https://reports.zellic.io/publications/perennial/findings/critical-vaultsol-erc-4626-inflation-attack-on-vault); [Zellic: Solera discussion](https://reports.zellic.io/publications/solera/sections/regarding-inflation-attacks-inflation-attacks)

### Inferences
- **Recommended formulas.** Use u128 intermediates throughout, with checked mul/div.
  - `shares_out = floor(assets_in * (total_shares + 10^δ) / (total_assets + 1))`
  - `assets_out = floor(shares_in * (total_assets + 1) / (total_shares + 10^δ))`
  - Round down on deposit and redeem, round up on mint and withdraw-by-assets, round up any fee the vault charges, and round down any rebate the vault pays.
  - Reject `shares_out == 0`, as Drift does.
  - δ = 3 to 6 is reasonable. With USDC at 6 decimals, share decimals of 9 to 12 fit easily in u64 or u128.
- **Tracked assets, not token balance.** `total_assets` should be a program-tracked counter that moves only on deposit, fee deposit, payout, and withdraw. It should not be read from `vault_usdc.amount`. Unsolicited SPL transfers then cannot move the share price. Excess lamports or tokens can be swept by admin through a bounded `sync` instruction. The Raydium 2026 changelog also deals with "excess lamports" handling.
- **Seed deposit.** At `initialize`, the admin should seed the vault with a small deposit whose shares are burned or locked to a dead PDA. This is defence in depth alongside the virtual offset.
- **Fee smoothing.** Rate-limit or stream fee deposits, following Drift's settlement caps, so a large fee deposit can't be sandwiched. Without that, someone could deposit right before a fee lands and request withdrawal right after. The 7-day cooldown, combined with "gains after request don't accrue," already blunts this.

### Gaps
- No Solana-specific vault code (Kamino kVault, Drift IF) was read to confirm their exact offset or rounding implementation.
- Kamino's audit reports were not opened to see whether they cover donation attacks.

## 3. Withdrawal queues/cooldowns; preventing stakers front-running known losses

### Takeaway
Copy Drift's insurance-fund model. A withdrawal request locks shares and freezes their value at request time, and the payout is min(value at request, value at completion). Stakers in cooldown therefore keep absorbing losses but forgo gains. Only one pending request is allowed per staker, and cancelling re-stakes at current price. Drift also blocks completion during high utilization, and the equivalent here is a gate tied to the circuit breaker or outstanding liabilities.

### Cited Findings
- Drift insurance fund rules — [Drift IF staking docs](https://docs.velocity.exchange/insurance-fund/insurance-fund-staking):
  - The cooldown is 13 days by default and set per spot market.
  - A request "freezes the share value at the time it is made. At completion, the payout is the smaller of the current value and that frozen value."
  - "Gains after a request do not reach the staker. Losses after it do."
  - A pending request blocks new stakes and new requests (`IFWithdrawRequestInProgress`).
  - Cancelling restakes at the current price, and any gain is forfeited to the remaining stakers.
  - Completion requires live utilization and its running average to be at or below 90%. The gate applies at completion, so the wait can stretch beyond 13 days.
- **Conflicting Drift figures.**
  - Older Drift material says 14 days ([Drift: Introducing IF staking](https://www.drift.trade/updates/introducing-insurance-fund-staking)).
  - Older docs cite an 80% utilization gate. The current page says 90% and 13 days.
  - An older hackmd write-up says stakers in cooldown still receive rewards ([hackmd](https://hackmd.io/@bigz/rkpNK0mAi)). Current docs contradict it.
  - Older v2 docs say "any net winning during the cooldown period is forgone and split amongst the current set of stakers, while a net loss is incurred by the unstaker" ([Drift v2 docs](https://drift-labs.github.io/documentation-v2/docs/Insurance%20Fund/-wQ3-insurance-fund-staking)).
- **Drift exploit (2026).** Press reports describe an April 2026 Drift exploit of about $280M. They say the insurance fund was untouched and IF withdrawals were to resume after relaunch. These are secondary reports — [CoinCentral](https://coincentral.com/drift-protocol-says-insurance-fund-deposits-remain-safe-after-280m-exploit/); [crypto.news](https://crypto.news/drift-says-insurance-fund-untouched-after-attack-withdrawals-to-resume/). docs.drift.trade now redirects to docs.velocity.exchange, and the relationship (rebrand?) was not confirmed.

### Inferences
- **Pending liabilities in share price.** Payouts are known before they are paid: positions opened under coverage will accrue funding for up to 24h. Make the price `total_assets - reserved_liabilities`, where `reserved_liabilities` is the sum over open `PositionCoverage` of (cap - paid), or a conservative estimate.
  - Reserve at coverage start (position open), not at payout. Anyone requesting withdrawal afterwards is then already priced against the obligation.
  - This mirrors JLP, whose AUM is counted "net of the value reserved to pay traders' profits" ([Jupiter JLP docs](https://docs.jup.ag/labs/perpetual-exchange/jlp-pool)).
- **Cooldown rules.** Use a 7-day cooldown with the min(request_value, completion_value) rule and one request per staker. Add a gate where completion is blocked, or pro-rated, while `breaker_tripped` is set or when free assets (total - reserved - pending_withdrawals) are insufficient.
- **Rebate-farming loop.** Without the 24h, per-cap, and per-market OI limits, a staker could also be a trader and farm rebates. Those limits bound that loop; the report should mention it.
- **Breaker size.** The 30% breaker should be measured against a recorded starting size or a high-water mark, not against current total assets. Otherwise withdrawals shrink the base. Decide whether withdrawals reset the base, or set a rule such as "base = max(starting, last epoch snapshot)" and document it.

### Gaps
- No primary-source description of Jupiter JLP's withdrawal mechanics beyond burning at virtual price minus a fee (no cooldown). Kamino's withdrawal-queue mechanics were also not researched.

## 4. Upgrade authority, admin keys, governance, role separation, on-chain parameter bounds

### Takeaway
Put the program upgrade authority in a dedicated Squads v4 multisig, separate from treasury and operations. Use a high threshold, a time lock, hardware wallets, and separate approve and execute steps. Squads v4 itself has been formally verified twice. Inside the program, separate pauser, parameter-setter, and payer/keeper roles. Enforce parameter bounds as constants in the program, so a compromised parameter key cannot set fee=100% or cap=∞.

### Cited Findings
- Squads advanced security practices — [Squads: Advanced security best practices](https://docs.squads.so/main/additional-resources/advanced-security-best-practices):
  - Keep a reserve treasury (85–95% of assets), an operations account (5–15%), and a Program Upgrade Account that is "Separate from both reserve and operations."
  - "Implement a threshold of 4/6 or higher."
  - Use short time locks (~10–15 min) for upgrades and longer ones for treasury.
  - "Always approve and execute transactions in separate steps."
  - Use dedicated hardware wallets from diverse vendors.
  - Separate the Proposer, Voter, and Executor roles. "Limiting who can initiate transactions creates a critical security barrier."
- Squads program upgrade flow ([same source](https://docs.squads.so/main/additional-resources/advanced-security-best-practices)):
  1. Build locally and hash.
  2. Deploy to a buffer.
  3. Have the team independently confirm the buffer hash.
  4. Upgrade from the buffer.
  5. Confirm the deployed hash.
- Squads simulation and signing discipline (same source):
  - Simulate in Explorer Inspector and watch for "New authority," "Upgraded program," and token "Approve" instructions.
  - Follow the "Two-Minute Rule" between signers, and beware durable nonces, which bypass it.
- **Squads v4 tooling and assurance.**
  - It exposes `multisig_set_time_lock` / "SetTimeLock" config actions — [Squads v4 crate source](https://docs.rs/crate/squads-multisig-program/latest/source/src/lib.rs); [Squads v4 GitHub](https://github.com/Squads-Protocol/v4)
  - Neodyme audited it — [Neodyme Squads v4 report](https://www.neodyme.io/reports/Squads-Multisig-v4.pdf)
  - Squads states it has undergone two formal verifications — [Squads v4 README](https://raw.githubusercontent.com/Squads-Protocol/v4/main/README.md)
  - Spending limits are a "pre-approved allowance" for a member, and admins can modify or revoke them — [Squads blog: spending limits](https://squads.xyz/blog/spending-limits)
- **Production example.** Raydium's program upgrade authority is a 3/4 Squads multisig — [Raydium docs](https://docs.raydium.io/security/admin-and-multisig)
- **Authority-transfer risk.** A single wrong character in the Squads vault PDA means permanent loss of upgrade authority, so test on devnet first. This is a secondary source — [upgrade authority wiki](https://publish.obsidian.md/sos/standard/wiki/upgrade-authority)

### Inferences
- **Role model (on-chain, stored in `Config`).**
  - `admin` is the Squads vault PDA with a time lock. It can rotate roles, change bounds-constrained params, and unpause.
  - `pauser` is a 1-of-N hot key or a monitoring bot. It can only set paused flags. Pausing is safe; unpausing is reserved for admin.
  - `param_setter` adjusts fee bps (2–10), per-market caps, and OI caps, only within compile-time `MIN_*`/`MAX_*` constants. Each change may also be rate-limited, for example a maximum delta per day.
  - `payer` (keeper, which can be a Cloudflare Worker key) can only submit coverage payouts. It is bounded by per-position cap, 24h window, per-market cap, per-epoch total cap, and the breaker. It can never withdraw principal.
  - `fee_depositor` is permissionless, since a deposit can only add assets.
- **Payer-key containment.** The payer key is the highest-risk hot key because it lives on Cloudflare. If compromised, the most it can drain is the per-epoch payout cap before the breaker or monitoring trips. Consider a Squads spending limit, or the program's own epoch cap, as a second ceiling.
- **Two-step admin transfer.** Use `propose_admin` then `accept_admin` to avoid fat-finger loss of admin.
- **Freezing upgrades.** Make the program immutable (`solana program set-upgrade-authority --final`) only after audits and some time live. Before then, a time-locked upgrade multisig is the norm. Long time locks for parameter changes give stakers time to exit, but the 7-day cooldown means a time lock under 7 days does not truly protect stakers. Weigh whether major changes deserve a time lock of at least 7 days.

### Gaps
- The Squads docs page fetch for time-lock semantics returned only summaries. Exact v4 permission bitmasks and time-lock behaviour (does it apply per transaction?) should be verified in [Squads dev docs](https://docs.squads.so/main/development/reference).
- No source was found on a 2026 Squads "Grid" or the current Squads product naming.

## 5. Solana vulnerability classes and how each applies to this vault

### Takeaway
Most Solana exploits come from not validating the accounts an instruction receives. Anchor's typed accounts (`Signer`, `Account<T>`, `Program<T>`, `has_one`, `seeds`/`bump`) and Anchor 1.0's new defaults close most classes. The vault-specific risks that remain are logic risks: rounding, liability accounting, payout authorization, and keeper trust.

### Cited Findings
- **Course provenance.** Solana's official Program Security course "modeled this course heavily on Coral's Sealevel Attacks repository" — [Solana: Program Security course intro](https://solana.com/developers/courses/program-security/security-intro). The sealevel-attacks repo holds "Examples of common exploits unique to the Solana programming model," one isolated issue and fix per program, and is not production templates — [coral-xyz/sealevel-attacks](https://github.com/coral-xyz/sealevel-attacks)
- **Lesson status.** Some course lessons are flagged "no longer maintained… code examples are not guaranteed to run" — [Solana course: Duplicate Mutable Accounts](https://solana.com/developers/courses/program-security/duplicate-mutable-accounts)
- **Type cosplay.** Using an unexpected account type where another was expected. The fix is Anchor's `Account<'info, T>`, which checks the discriminator — [Solana course: Type Cosplay](https://solana.com/developers/courses/program-security/type-cosplay)
- **Closing accounts.** Improper closing "creates an opportunity for reinitialization/revival attacks" — [Solana course: Closing Accounts](https://solana.com/developers/courses/program-security/closing-accounts)
- **PDA sharing.** Using one PDA across authority domains lets users reach funds that aren't theirs — [Solana course: PDA Sharing](https://solana.com/developers/courses/program-security/pda-sharing)
- **Duplicate mutable accounts.** Blocked by default in Anchor 1.0 (0.32+ per some docs) — [Anchor 1.0.0 notes](https://www.anchor-lang.com/docs/updates/release-notes/1-0-0)
- **Owner re-check and raw `AccountInfo`.** `.reload()` now re-checks the owner, and raw `AccountInfo` in Accounts structs raises a warning — [Anchor 1.0.0 notes](https://www.anchor-lang.com/docs/updates/release-notes/1-0-0)
- **Academic tooling.** Recent tools target missing owner/signer/key checks and arbitrary CPI — [arXiv 2603.16349 (2026)](https://arxiv.org/html/2603.16349v1); [arXiv 2309.03006 (fuzzing Solana)](https://arxiv.org/html/2309.03006v3)
- **Further guides.** Overviews of these classes and historical exploits — [Helius: Hitchhiker's Guide to Solana Program Security](https://helius.dev/blog/a-hitchhikers-guide-to-solana-program-security); [Helius: Solana hacks history](https://helius.dev/blog/solana-hacks)

### Inferences
Mapping of each class to this vault and its mitigation. These are applications of the cited classes; Anchor constraint names are standard.

- **Missing signer check.** `request_payout`, `set_params`, and `pause` must require the role key as `Signer` plus `has_one = payer` (or equivalent) against `Config`. `withdraw_complete` must require the staker's signature, or be permissionless but pay only to the stored staker ATA.
- **Missing owner check / account substitution.** A fake `Vault`, `Config`, or token account with attacker-controlled data is the risk.
  - Use `Account<'info, Vault>` with seeds and bump, and `has_one = vault_usdc`.
  - Use `token::mint = USDC_MINT, token::authority = vault_authority` on the vault token account.
  - On user destination accounts, check `token::mint` so the transfer can't go to an account holding a different mint.
- **Type cosplay.** Anchor discriminators handle it. Never use `UncheckedAccount` for state.
- **PDA seed collisions.** Use a distinct static prefix per account type. Use fixed-width ids, `position_id: u64` LE bytes rather than variable strings, so `["cover", a, b]` cannot collide. Never concatenate variable-length user strings without a length prefix. Store canonical bumps and use `bump = x.bump`.
- **Arithmetic overflow and precision.**
  - Set `overflow-checks = true` in the release profile and use `checked_*` or u128 intermediates.
  - Never use floats.
  - Round in the vault's favour (section 2).
  - Fee bps maths should use `fill_notional * bps / 10_000` rounded up for fees and down for rebates.
  - Guard timestamps: use `Clock::get()?.unix_timestamp` and never a client-supplied time.
- **Arbitrary CPI.** Only CPI into `Program<'info, Token>` (classic). If the program ever calls Jupiter or other programs, pin program IDs. Never CPI to a program ID taken from `remaining_accounts` or client input.
- **Reinitialization.** Use `init` (not `init_if_needed`) for `Config`, `Vault`, `ShareMint`, `PositionCoverage`, and `WithdrawRequest`. If `init_if_needed` is ever used (e.g., for a staker ATA), make sure that state cannot be reset. Anchor's #4239 now also checks dup-mut on `init_if_needed`.
- **Closing accounts / revival.** Closing `PositionCoverage` or `WithdrawRequest` must use Anchor `close = recipient`, which zeroes data and sets the closed discriminator. If a closed coverage account could be re-created for the same position_id, the trader could be paid twice. Either keep a "paid" bitmap or epoch counter, or do not close coverage accounts until after the epoch ends.
- **`remaining_accounts` abuse.** Batch payouts may pass many trader accounts in `remaining_accounts`. Each one must be manually checked: owner == Token program, mint == USDC, owner matches a signed payout list or merkle leaf, and no duplicates. The safer alternative is the merkle-claim pattern (section 7), where traders pull and no remaining_accounts are needed.
- **Duplicate mutable accounts.** Blocked by default in Anchor 1.x. Still explicitly check that `source != destination` in any manual token-move helper. Also check that staker and vault accounts differ in withdraw and deposit.
- **Vault-specific logic risks.**
  - A keeper overpays: covered by caps.
  - Stale funding data: the off-chain oracle of "funding cost" means the program cannot verify Jupiter borrow fees. Bound it per position and per epoch.
  - Sandwiching fee deposits: covered by streaming.
  - Breaker bypass: compute the breaker inside every payout instruction, not in a separate crank.

### Gaps
- The full sealevel-attacks list was not retrieved from the repo; GitHub only displayed the folder structure. Expected list, unverified: signer-auth, account-data-matching, owner-checks, type-cosplay, initialization, arbitrary-cpi, duplicate-mutable-accounts, bump-seed-canonicalization, pda-sharing, closing-accounts, sysvar-address-checking.
- The Anchor security guide page returned 410 Gone, so a full list of automatic checks could not be quoted.

## 6. Audit/verification practices in 2025–2026

### Takeaway
The current baseline:
- Verified, reproducible builds through `solana-verify`, maintained by Ellipsis Labs and OtterSec and shown on Explorer, SolanaFM, and Solscan. Anchor 0.32+ `anchor verify` uses it.
- One or more audits from Solana-specialist firms.
- Optionally, Certora Solana Prover formal verification of core invariants.
- An Immunefi bug bounty.
- A Squads-controlled upgrade with a buffer-hash check.

### Cited Findings
- **Verified builds.**
  - They compare the hash of the on-chain program with a Docker-reproducible local build using the Solana Verify CLI.
  - The process was "designed and is maintained by Ellipsis Labs and OtterSec."
  - OtterSec's verify API feeds Explorer and SolanaFM.
  - Remote submit (`solana-verify remote submit-job`) is mainnet-only. This detail comes from localized doc copies.
  - Sources: [Solana docs: Verified builds](https://solana.com/docs/programs/verified-builds.md); [Solana guide (zh)](https://solana.com/zh/developers/guides/advanced/verified-builds)
- `anchor verify` now uses `solana-verify` (Anchor 0.32) — [Anchor 0.32.0 notes](https://www.anchor-lang.com/docs/updates/release-notes/0-32-0)
- **Certora Solana Prover.**
  - It verifies compiled sBPF bytecode directly, with rules written in CVLR (a Rust-embedded DSL). A failed rule produces a counterexample.
  - Certora reports verifying SPL Token-2022 and P-Token.
  - `cargo-certora-sbf` integrates it into Rust workflows.
  - Sources: [Certora Solana Prover docs](https://docs.certora.com/en/latest/docs/solana/index.html); [Certora blog: Token Extensions audit](https://certora.com/blog/token-extensions-audit); [cargo-certora-sbf](https://lib.rs/crates/cargo-certora-sbf)
  - A third-party article calls it "beta" — [dev.to (secondary)](https://dev.to/ohmygod/beyond-fuzzing-how-the-certora-solana-prover-catches-bugs-at-the-bytecode-level-that-fuzzers-miss-fn2)
- **Kamino as the production bar.**
  - Earn vaults audited by Sec3 (2025-02-06), Offside Labs (2025-04-12), and OtterSec (2024-12-09), plus a Certora verification dated 2025-06-27 — [Kamino security](https://kamino.com/docs/security)
  - Immunefi bounty covers the KVault program with a maximum payout of $1,500,000 — [Immunefi: Kamino](https://immunefi.com/bug-bounty/kamino/)
  - Ackee published Kamino Lend fuzz tests (Trident) — [Ackee: Kamino Lend fuzz tests](https://ackee.xyz/blog/kamino-lend-fuzz-tests-summary/)
- **Squads as the multisig bar.** Neodyme audit plus two formal verifications — [Neodyme report](https://www.neodyme.io/reports/Squads-Multisig-v4.pdf); [Squads v4 README](https://raw.githubusercontent.com/Squads-Protocol/v4/main/README.md)

### Inferences
- **Recommended pipeline for easy.perp.**
  1. Anchor 1.x with `overflow-checks`.
  2. Unit tests plus LiteSVM/Mollusk (not researched) and Trident fuzzing of the invariants: share price is monotonic except for payouts; sum of claims ≤ assets; payouts ≤ caps.
  3. Certora rules for those invariants, if budget allows.
  4. One audit from OtterSec, Neodyme, Sec3, Zellic, Offside, or Ackee before taking real TVL.
  5. A `security.txt` (`solana-security-txt` macro) and an Immunefi bounty sized to about 10% of TVL at risk. The 10% convention is common but not sourced here.
  6. Verified build on mainnet.
  7. Monitoring of vault balance, the breaker, payer spend rate, and upgrade-authority changes, with alerts to the pauser.
- For a hackathon: launch with a low TVL cap enforced on-chain (`max_total_assets`) until audited.

### Gaps
- The verified-builds page returned HTTP 429, so `security.txt` and Squads-integration details were not confirmed from the English primary page.
- Monitoring tools for Solana in 2026 (e.g., Hypernative, Sec3 WatchTower, Helius webhooks) were not researched.
- No source was found for typical 2026 audit pricing.

## 7. How existing Solana programs do similar things, and what to copy

### Takeaway
- From Drift's insurance fund, copy the cooldown and loss-absorbing withdrawal semantics, the one-request rule, and rate-limited revenue settlement.
- From JLP, copy share pricing net of reserved trader liabilities and an AUM cap.
- From Kamino kVaults, copy the assurance stack.
- From Jito, Jupiter, or Streamflow merkle distributors, copy the merkle-root-plus-ClaimStatus-PDA pattern for batched rebate payouts, which avoids `remaining_accounts` loops.

### Cited Findings
- **Drift IF.** Covered in sections 2 and 3, including settlement caps — [Drift IF docs](https://docs.velocity.exchange/insurance-fund/insurance-fund-staking)
- **JLP.**
  - Virtual price = pool AUM (USD), net of value reserved for trader profits, divided by JLP supply.
  - 75% of Jupiter Perps fees go to the pool.
  - New minting halts when the AUM cap is reached.
  - Burn redeems at virtual price minus a fee.
  - Sources: [Jupiter: JLP pool](https://docs.jup.ag/labs/perpetual-exchange/jlp-pool); [Jupiter: Earn/JLP](https://docs.jup.ag/user-docs/earn/jlp/earn)
  - The pool account has an `addRemoveLiquidityBps` field for the add/remove fee — [Jupiter dev docs: pool account](https://developers.jup.ag/docs/perps/pool-account)
- **Kamino.** Audits, a Certora verification, and a $1.5M Immunefi bounty for kVault — [Kamino security](https://kamino.com/docs/security); [Immunefi Kamino](https://immunefi.com/bug-bounty/kamino/). Kamino also launched "contract-level security controls for lending vaults" in 2026; this is a secondary report — [KuCoin news](https://www.kucoin.com/news/flash/kamino-launches-contract-level-security-controls-for-lending-vaults)
- **Merkle distributors.**
  - Jito's distributor lives at [jito-foundation/distributor](https://github.com/jito-foundation/distributor). Its program ID is reported as `mERKcfxMC5SqJn4Ld4BUris3WKZZ1ojjWJ3A3J5CKxv` (community docs). It uses rent-paying per-claim accounts, about 0.002 SOL each — [Light Protocol merkle-distributor overview (secondary)](https://deepwiki.com/Lightprotocol/program-examples/10.3-merkle-distributor-implementation); [Jito tip distribution docs](https://jito-foundation.gitbook.io/mev/mev-payment-and-distribution/tip-distribution-program)
  - Jupiter's fork: [jup-ag/distributor](https://github.com/jup-ag/distributor)
  - Streamflow's fork derives ClaimStatus from (distributor, claimant). Neodyme audited it — [Neodyme: Streamflow Distributor](https://www.neodyme.io/reports/Streamflow-Distributor.pdf)
  - The Solana Foundation template uses a claim-status PDA `["claim", airdropState, recipient]` to prevent double claims — [Solana merkle airdrop template](https://solana.com/developers/templates/merkle-airdrop)
  - Light Protocol offers a compressed-account variant that avoids per-claim rent — [Light Protocol (secondary)](https://deepwiki.com/Lightprotocol/program-examples/10.3.1-architecture-and-features)

### Inferences
- **Rebate payouts as merkle epochs.** Every N hours, the keeper computes each trader's eligible rebate off-chain. Each is min(funding/borrow paid in the first 24h, per-market cap), only for positions within the OI caps. The keeper then posts one `RebateEpoch { root, total, epoch_id }`.
  - On-chain checks: `total ≤ epoch_cap`, `total ≤ free_assets`, breaker not tripped, and the root is set by the `payer` role.
  - At post time, move `total` from free assets into `reserved_liabilities`, so share price drops before claims and stakers can't escape it.
  - Traders, or a gasless relayer on Cloudflare, claim with a proof. `ClaimStatus` PDAs prevent double claims, and unclaimed amounts return to the vault after expiry.
  - This replaces trust in a per-position on-chain check with a bounded, auditable trust in the keeper. Per-epoch caps limit the blast radius.
- **Direct-credit alternative.** Because Privy embedded wallets are app-controlled UX, the keeper can auto-submit claims, so traders don't need to act.
- **From JLP.** Copy the AUM cap (`max_total_assets`) and an optional deposit/withdraw fee in bps to deter just-in-time deposits around fee events.
- **From Drift.** Copy min(request value, completion value), the one-pending-request rule, cancellation forfeiture, rate-capped revenue settlement, and the zero-share rejection.

### Gaps
- The exact ClaimStatus seeds and the clawback/expiry logic in jito-foundation/distributor source were not read.
- The source code of Marginfi and Kamino vaults was not researched.
- Drift's on-chain IF struct fields (e.g., `if_shares`, `last_withdraw_request_value`) were not verified from source.
- Drift's status after its 2026 exploit, and its relationship to velocity.exchange, are unconfirmed.
