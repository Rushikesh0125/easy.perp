# Incidents and Abuse Patterns Relevant to a Solana Funding Vault (fee-funded funding/borrow rebate pool)

Scope: real exploits and failures of DeFi vaults, insurance funds, perp liquidity pools and reward distributors through late 2026, plus economic/abuse risks of fee-funded rebate pools. Product context: easy.perp funding vault (USDC stakers, share of app trading fees, off-chain keeper computes 24h funding/borrow rebates from Jupiter Perps / possibly Hyperliquid stock perps, circuit breaker, per-market caps, 7-day withdrawal cooldown, Privy embedded wallets, sponsored fees).

Note on sources: Loss figures differ between outlets for almost every incident; ranges are given where sources disagree. Helius's "Solana Hacks" history (covers Mar 2020 to Apr 2025, 38 incidents) is used as a consolidated secondary source and cross-checked against rekt.news / news coverage where possible.

---

## 1. Solana incidents relevant to vaults and payouts (2022 to 2026)

### Takeaway
On Solana, the big losses came from three things: missing account/mint validation (Cashio, Crema), manipulable or badly validated prices (Mango, Nirvana, Loopscale, Save), and compromised admin or signer authority (Raydium, Pump.fun insider, Drift 2026). The largest Solana DeFi loss since Wormhole, Drift (Apr 1, 2026, about $270M to $286M), had no code bug. It combined a 2-of-5 Security Council with a zero timelock, signatures pre-collected through social engineering using durable nonces, and an oracle that accepted a thinly traded fake token.

### Cited Findings

**Wormhole (Feb 2, 2022), about $326M (some sources say $320M)**
- A signature verification flaw let the attacker forge guardian approvals and mint 120K wETH. Jump Crypto reimbursed the loss. — [Helius: Solana Hacks](https://helius.dev/blog/solana-hacks)

**Cashio (Mar 23, 2022), about $48M to $52.8M**
- Missing mint/collateral validation let the attacker pass fake collateral accounts and "infinite mint" CASH. The stablecoin lost 98% of its value within hours. — [rekt.news: Cashio](https://rekt.news/cashio-rekt/); [BeInCrypto](https://beincrypto.com/solana-fake-account-exploit-on-cashio-how-it-happened)
- Helius puts the loss at $52.8M, with $27.8M returned and $25M unrecovered. — [Helius](https://helius.dev/blog/solana-hacks)

**Crema Finance (Jul 2-3, 2022), about $8.7M to $8.8M**
- A fake tick account bypassed owner checks, and flash loans from Solend inflated LP fee claims, so the program paid out "millions in excess LP fees." $7.2M was returned and the attacker kept a $1.6M bounty. — [rekt.news: Crema](https://rekt.news/crema-finance-rekt); [CoinDesk](https://www.coindesk.com/tech/2022/07/04/solana-defi-protocol-crema-loses-88m-in-exploit); [Blockworks](https://blockworks.co/news/solana-based-liquidity-protocol-cremafinance-hacked-for-8-7m); [Helius](https://helius.dev/blog/solana-hacks)
- This is directly relevant because a fee or rebate claim computed from attacker-supplied accounts paid out more than was earned.

**Nirvana Finance (Jul 28, 2022), about $3.5M**
- A flash loan manipulated the bonding curve, minting ANA at an inflated rate. OtterSec said the method resembled the Crema attack, and Nirvana said the fault was in its own program. — [rekt.news: Nirvana](https://www.rekt.news/nirvana-rekt); [Helius](https://helius.dev/blog/solana-hacks)

**Solend SLND1 governance (Jun 19-20, 2022), no direct loss**
- One whale held about 95% of SOL deposits in Solend's main pool, with a position at risk of liquidation (about $20M of SOL). SLND1 gave Solend Labs emergency power to take over the account and liquidate it OTC. It passed with about 97% support on a 1.13% turnout, barely over the 1% quorum, after a 6-hour vote. — [Fortune](https://fortune.com/2022/06/19/solana-defi-platform-votes-to-control-whale-account-via-emergency-powers-in-bid-to-avoid-liquidation-chaos/); [The Defiant](https://thedefiant.io/news/markets/solend-whale-proposals-freeze-account)
- After backlash, SLND2 reversed it with about 99.8% support, and the voting period was extended from 6 hours to 1 day. — [The Block](https://www.theblock.co/news/defi/2022-06-20-new-solend-vote-invalidates-governance-decision-to-take-over-whale-account-153011); [Fortune](https://fortune.com/2022/06/20/solana-defi-platform-solend-votes-to-reverse-emergency-powers-to-take-over-whale-account/)
- Lesson: concentration risk (one depositor or one position dominating a pool) plus rushed, low-quorum emergency governance destroys trust.

**Mango Markets (Oct 11, 2022), $116M drained ($67M returned, about $47M net)**
- The attacker inflated the MNGO oracle price through leveraged perp trades, then borrowed against the inflated unrealized PnL. — [Helius](https://helius.dev/blog/solana-hacks)
- Knock-on effect: UXD ($19.9M) and Tulip ($2.5M) had vault funds frozen in Mango lending pools until they were recovered. — [Helius](https://helius.dev/blog/solana-hacks)

**Save (formerly Solend) (Nov 2, 2022), $1.26M bad debt**
- Outdated oracle feeds let attackers over-borrow. The treasury covered the bad debt. — [Helius](https://helius.dev/blog/solana-hacks)

**Raydium (Dec 16, 2022), $4.4M**
- A Trojan compromised the Pool Owner private key, and the attacker abused admin functions. LPs were compensated from treasury and team tokens. — [Helius](https://helius.dev/blog/solana-hacks)

**Other Solana admin, key and governance failures (2022 to 2024)**
- Audius governance (Jul 2022), $6.1M: a malicious proposal reconfigured treasury permissions. — [Helius](https://helius.dev/blog/solana-hacks)
- Synthetify DAO (Oct 2023), $230K: a malicious proposal passed in an inactive DAO. — [Helius](https://helius.dev/blog/solana-hacks)
- Saga DAO (Jan 2024), $60K: a multisig with a very low threshold plus a compromised founder account. — [Helius](https://helius.dev/blog/solana-hacks)
- Cypher (Aug 2023), $1.04M, plus $317K of insider theft in 2024. — [Helius](https://helius.dev/blog/solana-hacks)
- Pump.fun (May 16, 2024), $1.9M: a former employee abused withdrawal authority plus a flash loan. Funds were fully restored. — [Helius](https://helius.dev/blog/solana-hacks)
- Aurory (Dec 2023), about $830K: a race condition on parallel buy requests inflated an off-chain balance, despite an audit. This matters for an off-chain keeper ledger. — [Helius](https://helius.dev/blog/solana-hacks)

**Custodial and infrastructure key leaks (2022 to 2025)**
- Slope wallet (Aug 2022), about $8M: seed phrases were sent to a central logging server. — [Helius](https://helius.dev/blog/solana-hacks)
- Solareum (Mar 2024), $520K to $1.4M: keys imported into a Telegram bot were exposed. — [Helius](https://helius.dev/blog/solana-hacks)
- DEXX (Nov 16, 2024), about $21M to $30M: private keys were exposed in plaintext through an `export_wallet` server request. — [Helius](https://helius.dev/blog/solana-hacks)
- Banana Gun (Sep 19, 2024), $1.4M: a Telegram message-oracle flaw. — [Helius](https://helius.dev/blog/solana-hacks)
- NoOnes (Jan 2025), about $7.9M to $8M: a Solana bridge flaw drained hot wallets. — [Helius](https://helius.dev/blog/solana-hacks)
- Upbit (Nov 27, 2025), about $30.4M to $37M: one Solana hot wallet was drained (SOL, USDC, BONK, JUP, RAY, and others). Upbit covered the loss from its own holdings. — [Decrypt](https://decrypt.co/350196/south-koreas-upbit-36-million-loss-solana-hot-wallet-breach); [FXStreet](https://www.fxstreet.com/cryptocurrencies/news/upbit-hit-with-37-million-loss-following-solana-wallet-breach-202511280026)

**Front-end, DNS and supply chain**
- Parcl front-end (Aug 20, 2024), loss undisclosed: a DNS hijack redirected users to a draining site. — [Helius](https://helius.dev/blog/solana-hacks)
- Thunder Terminal (Dec 27, 2023), $240K: a compromised third-party MongoDB connection URL. — [Helius](https://helius.dev/blog/solana-hacks)
- `@solana/web3.js` npm backdoor (Dec 2-3, 2024; CVE-2024-54134 / GHSA-jcxm-7wvp-g6p5)
  - Phishing compromised a publish-access account, and malicious versions 1.95.6 and 1.95.7 were published.
  - The added `addToQueue` function exfiltrated private keys to `sol-rpc[.]xyz` through Cloudflare-looking headers.
  - The exposure window was about 15:20 to 20:25 UTC on Dec 3. Backend bots and dapps that handle keys directly were at risk; non-custodial wallets were not.
  - Losses were about $130K to $160K. The fix is v1.95.8, and maintainers advised rotating authority keys.
  - Sources: [NVD CVE-2024-54134](https://nvd.nist.gov/vuln/detail/CVE-2024-54134); [The Register](https://www.theregister.com/2024/12/05/solana_javascript_sdk_compromised/); [Socket](https://socket.dev/blog/supply-chain-attack-solana-web3-js-library); [The Hacker News](https://thehackernews.com/2024/12/researchers-uncover-backdoor-in-solanas.html); [CNCF TAG-Security catalog](https://tag-security.cncf.io/community/catalog/compromises/2024/solana_web3js/)

**Loopscale (Apr 26, 2025), about $5.8M (about 5.7M USDC plus 1,200 SOL, about 12% of TVL)**
- Two weeks after launch, the attacker manipulated Loopscale's pricing of RateX PT collateral to take undercollateralized loans and drain the USDC and SOL vaults. — [The Block](https://www.theblock.co/post/352083/solana-defi-protocol-loopscale-hit-with-5-8-million-exploit-two-weeks-after-launch); [Blockworks](https://blockworks.co/news/loopscale-loss-oracle-attack); [Halborn](https://www.halborn.com/blog/post/explained-the-loopscale-hack-april-2025)
- Rekt notes that an earlier audit had flagged oracle validation problems. — [rekt.news: Loopscale](https://rekt.news/loopscale-rekt)
- The hacker returned funds for a 10% bounty. Sources conflict on whether the return was full: [Cointelegraph](https://cointelegraph.com/news/loopscale-recovers-funds-after-defi-exploit-hacker-negotiations) vs Rekt/Helius ("fully returned by Apr 29").

**Drift Protocol (Apr 1, 2026), about $270M to $286M (sources vary)**
- Durable-nonce setup:
  - Drift's admin sat with a Security Council multisig. On Mar 23, four durable nonce accounts were created, two tied to council members and two controlled by the attacker.
  - The attacker obtained pre-signed admin transactions, likely through social engineering or misrepresented transactions. Because they used durable nonces, they did not expire.
  - A council migration on Mar 27 produced a 2-of-5 multisig with a 0-second timelock. One account says the attacker also got a pre-signed nonce transaction from a member of the new multisig on Mar 30.
  - Sources: [CoinDesk](https://www.coindesk.com/tech/2026/04/02/how-a-solana-feature-designed-for-convenience-let-an-attacker-drain-usd270-million-from-drift); [BlockSec](https://blocksec.com/blog/drift-protocol-incident-multisig-governance-compromise-via-durable-nonce-exploitation); [BleepingComputer](https://www.bleepingcomputer.com/news/security/drift-loses-280-million-north-korean-hackers-seize-security-council-powers); [Chaos Labs on X](https://x.com/chaoslabs/status/2039717335309713906)
- Fake-collateral drain:
  - The attacker minted 750M "CarbonVote Token" (CVT), seeded a Raydium pool with about $500, and wash-traded it until the oracle (reported as Switchboard) priced it at about $1.
  - Admin powers then listed CVT as collateral and raised withdrawal limits. About 20 vaults were drained in about 12 minutes.
  - Stolen assets included $51.6M USDC, 125K wSOL, cbBTC and JLP. Funds were bridged out through Circle CCTP, and TVL fell from over $550M at peak to about $24M.
  - Sources: [Unchained](https://unchainedcrypto.com/drift-protocol-suffers-285-million-exploit-after-admin-key-compromise-and-oracle-manipulation-unchained/); [CoinMarketCap](https://coinmarketcap.com/top-stories/69cdcedbba76c938030ee216/)
- Attribution: Drift later linked the attack to a six-month social engineering operation by suspected North Korean actors. Mandiant had not formally attributed it at the time of that report. — [The Block](https://www.theblock.co/post/396361); [The Block (ZachXBT/Circle USDC criticism)](https://www.theblock.co/news/ecosystems/2026-04-02-drift-280m-exploit-zachxbt-circle-396183)
- Insurance fund: Drift said the fund was not impacted because the protocol was paused before liquidation or bankruptcy losses were finalized. Stakers can withdraw only once the protocol relaunches, and Drift floated using protocol-owned fund assets in recovery, which drew backlash. — [crypto.news](https://crypto.news/drift-says-insurance-fund-untouched-after-attack-withdrawals-to-resume/); [CoinCentral](https://coincentral.com/drift-protocol-says-insurance-fund-deposits-remain-safe-after-280m-exploit/)
- Third-party analysis argues a transaction cosigner or policy engine could have blocked the transactions. This is a vendor claim. — [Blockaid](https://blockaid.io/blog/285m-gone-how-blockaids-cosigner-could-have-protected-drift-protocol)

**Aggregate Solana statistics (to Q1 2025)**
- 38 incidents, about $600M gross and about $131M net losses. Recovery depended on whether the protocol had a treasury or insurance (Wormhole, Pump.fun and UXD were made whole; Cashio, Slope and DEXX were not). — [Helius](https://helius.dev/blog/solana-hacks)

### Inferences
- What would have prevented these, mapped to the funding vault:
  - **Cashio, Crema:** strict Anchor account constraints (owner, mint, PDA seeds, `has_one`) on every account the payout instruction reads, especially any account that asserts a fee or funding amount.
  - **Mango, Loopscale, Nirvana, Drift:** never let a manipulable price or attacker-influenced metric set the size of a payout. The keeper's funding/borrow figures must come from venue state that the trader cannot cheaply move, and must be bounded by per-position, per-market and global caps that are enforced on-chain.
  - **Raydium, Pump.fun, Drift:** treat the upgrade authority, admin authority and keeper signer as separate keys. Admin parameter changes (caps, payout limits, new markets) should go through a timelock (Drift's 0-second timelock was the critical failure). Avoid durable-nonce-signed admin transactions, or invalidate outstanding nonces when signers rotate.
- The funding vault's circuit breaker should trip on a payout rate or anomaly, not only on a manual pause. Drift's insurance fund survived because the protocol paused before losses were realized.
- Because of the web3.js incident, the keeper and fee-payer service should pin dependency versions (lockfile plus integrity hashes) and never hold the vault admin key on the same host.

### Gaps
- I did not obtain Drift's final official post-mortem. Figures and timeline come from early coverage and analyses.
- Loopscale's own post-mortem was not found, and whether funds were fully returned is disputed.
- I did not find authoritative details of a Drift v1 insurance-fund incident (2022); not covered.
- I did not search for 2026 Solana exploits after Drift (May to Nov 2026) beyond the HIP-3 events below. There may be relevant later incidents.

---

## 2. Perp liquidity pool and insurance fund failures

### Takeaway
Perp backstop pools (HLP, the dYdX insurance fund, GLP) are mostly lost through market manipulation in thin markets, oracle anomalies and accounting reentrancy, not through key theft. Attackers deliberately make a pool the counterparty of last resort and push a loss onto it. The same "pool absorbs losses" design repeats for venue-specific oracle failures, such as the 2026 HIP-3 stock-perp events.

### Cited Findings

**GMX v1 (Jul 9, 2025), about $40M to $42M on Arbitrum**
- A reentrancy flaw let the attacker open shorts directly from the vault contract and manipulate the global average short price. That inflated AUM and therefore the GLP price, which the attacker then redeemed against. — [The Block](https://www.theblock.co/post/361806/hacker-drains-42-million-from-decentralized-perpetual-exchange-gmx); [CertiK](https://www.certik.com/blog/gmx-incident-analysis); [Sherlock](https://sherlock.xyz/post/gmx-exchange-hack-explained)
- Halborn says the fix for a 2022 issue introduced the vulnerability and went unaudited. — [Halborn](https://www.halborn.com/blog/post/explained-the-gmx-hack-july-2025)
- V1 trading and GLP mint/redeem were disabled on Arbitrum and Avalanche. Funds were returned for a bounty, reported as about $5M or 10% (sources differ). — [Halborn](https://www.halborn.com/blog/post/explained-the-gmx-hack-july-2025); [CertiK](https://www.certik.com/blog/gmx-incident-analysis)

**Hyperliquid HLP, ETH whale (Mar 12, 2025), about $4M HLP loss**
- A roughly $200M to $306M (reports vary) ETH long withdrew margin and was liquidated into HLP, which made the whale money while HLP lost money. — [The Block](https://www.theblock.co/post/345866/hype-drop-hlp-vault-loss-hyperliquid-whale-liquidation)
- Hyperliquid then raised maintenance margin requirements and cut max leverage to 40x for BTC and 25x for ETH. — [The Block](https://www.theblock.co/post/345866/hype-drop-hlp-vault-loss-hyperliquid-whale-liquidation)

**Hyperliquid JELLYJELLY (Mar 26, 2025)**
- A whale's short was liquidated into HLP, which faced about $12M of unrealized loss.
- Validators intervened: they delisted the token and settled at a reset oracle price of $0.0095, turning the loss into about a $703K profit. Critics, including Bitget's CEO, questioned the integrity of the intervention. — [The Block](https://www.theblock.co/post/348314/hyperliquid-delists-jellyjelly-memecoin-amid-whale-manipulation-fiasco)

**Hyperliquid POPCAT (Nov 2025), about $4.9M to $5M HLP loss**
- The attacker used about $3M of capital, placed a $20M buy wall at $0.21, then cancelled it, leaving HLP with the bad debt. This was the third manipulation event of 2025. — [The Defiant](https://thedefiant.io/large-popcat-trades-result-in-usd5-million-loss-for-hyperliquid-vault); [Yahoo/CoinDesk syndication](https://finance.yahoo.com/news/hyperliquid-hit-third-market-manipulation-113215395.html); [Cointelegraph](https://cointelegraph.com/news/hyperliquid-hlp-popcat-attack-3m-wipeout)
- CoinGecko notes that HLP's role as backstop liquidator makes it a repeatable target. It also mentions a further Fartcoin-related incident in April 2026, and a January 31, 2026 ETH liquidation that added $15M to depositors' returns. — [CoinGecko HLP analysis](https://www.coingecko.com/learn/hyperliquid-hlp-vault-analysis)

**Hyperliquid HIP-3 stock perps (2026)**
- **xyz:SKHYNIX (trade.xyz, July 2026):**
  - A bad print on the Korean alternative venue NXT fed the oracle, and the perp fell 17.9%. Price bounds capped the fall, against a 28.7% implied drop.
  - About $57.4M of liquidations hit 960 long accounts (figures not confirmed by Hyperliquid or trade.xyz).
  - Hyperliquid says deployers own oracle definition and market operation. Deployers must stake 500K HYPE.
  - Sources: [BeInCrypto](https://beincrypto.com/hyperliquid-sk-hynix-perp-oracle-liquidations/); [Yahoo Finance](https://finance.yahoo.com/markets/crypto/articles/hyperliquid-explains-57-million-sk-114320781.html); [Bitbase](https://www.bitbase.com/news/hyperliquid-responds-to-trade-xyz-sk-hynix-pricing-error-what-hip-3-traders-should-learn)
- **Ventuals SpaceX perp (May 2026):** reportedly fell on bad oracle data. This comes from a single secondary source. — [Perpex](https://perpex.co/research/hyperliquid-stocks)
- **Concentration:** trade.xyz held $1.58B of $1.74B HIP-3 open interest (late March 2026). — [Perpex](https://perpex.co/research/hyperliquid-stocks)

**dYdX v3 YFI (Nov 17, 2023), about $9M insurance fund loss (about 40% of the v3 fund)**
- A targeted manipulation of YFI longs led to about $38M of liquidations, and the fund covered the shortfall. The same actor had run the strategy on SUSHI-USD a week earlier and withdrew about $5M.
- About $13.5M remained in the fund. dYdX raised margin requirements on less-liquid markets.
- Sources: [The Block](https://www.theblock.co/post/263632/dydxs-insurance-fund-lost-9-million-as-a-result-of-targeted-attack); [The Block post-mortem coverage](https://www.theblock.co/news/regulation/2024-01-03-dydx-publishes-post-mortem-9-million-november-attack-270275); [Blockworks](https://blockworks.co/news/dydx-v3-targeted-attack-yfi-price)

**Mango Markets (2022):** listed in section 1. It is the canonical case of a perp platform's own oracle and PnL being used to drain lending vaults.

### Inferences
- For the funding vault, the HIP-3 cases matter most: Hyperliquid stock-perp funding and oracle data can be wrong (bad prints, off-hours pricing, deployer-defined oracles). A keeper that reads venue funding and reimburses it can be made to overpay by an anomalous funding print.
  - Mitigations: compute rebates from time-averaged funding.
  - Cap per-hour and per-position rebate rates in absolute terms.
  - Exclude or zero-cap markets whose deployer oracle or venue reliability is unproven.
  - Hold payouts for a short delay so the circuit breaker can act before payment.
- The dYdX and HLP cases show that thin markets plus a backstop invite a targeted attack. Per-market caps should scale with the market's liquidity and open interest, not be uniform.
- The JELLY case shows that discretionary interventions (resetting prices, delisting) protect the pool but cost credibility. Pre-publishing emergency rules (what triggers the breaker, how pending rebates are treated) limits that cost.

### Gaps
- No Drift v2 insurance fund drawdown incident specific to market manipulation was researched. Drift's 2026 hack did not hit the insurance fund.
- I found no published case of a funding-rate rebate or reimbursement program being drained through funding manipulation specifically. The risk is inferred from analogous oracle and payout cases.
- No trade.xyz post-mortem was found for SKHYNIX.

---

## 3. Reward and rebate abuse patterns (wash trading, sybils, hedged subsidy farming)

### Takeaway
Any subsidy paid per unit of volume or per position is farmed. The typical strategy is to hedge delta-neutral across venues, collect the subsidy, and split activity across many wallets. Protocols respond mostly after the fact: exclusion rules (self-trade, wash, multi-account), retroactive de-sybil sweeps, organic-activity weighting, and partial rather than 100% rebates. A per-position "first 24 hours of funding paid" subsidy is a textbook carry-trade target.

### Cited Findings
- **Delta-neutral farming is standard practice.** Guides tell farmers to open a long on the farmed DEX and an equal short on another DEX or a CEX (for example, a $1,000 DEX long against a $1,000 MEXC short), or to buy spot against a perp short, rebalancing so net delta stays near zero while volume and points accrue. — [Oak Research guide](https://oakresearch.io/en/analyses/fundamentals/ultimate-guide-farming-perp-dex-airdrop-2025); [airdrops.io 2026 strategies](https://airdrops.io/blog/perp-dex-farming-strategies-2026/); [OneKey guide](https://onekey.so/blog/ecosystem/perp-dex-point-farming-practical-guide-from-beginner-to-advanced-20260123120930) (affiliate-style sources; they describe farmer behaviour, not official policy)
- **Retroactive de-sybil sweeps.** Points from wash trading, bots or clustered wallets can be removed retroactively, and hedged positions are not automatically safe. Variational reportedly prioritizes organic behaviour. — [pccrypto substack: Variational](https://pccrypto.substack.com/p/variational-crypto-airdrop); [pccrypto: Farming DEX airdrops](https://pccrypto.substack.com/p/farming-dex-airdrops-a-practical)
- **dYdX Surge Season 7.**
  - Terms: 100% fee rebates for front-end traders in Oct 2025, and 50% for API traders through year end.
  - Chaos Labs ran wash-trading detection to protect program integrity.
  - Source: [dYdX blog](https://www.dydx.xyz/blog/fee-free-trading-1m-rewards-surge-season-7-launches-on-dydx)
- **Exclusion clauses are now standard.**
  - edgeX does not score wash or self-trading and may remove abnormal transactions. — [followin: perp DEX analysis](https://followin.io/en/feed/20945062)
  - Gate's zero-fee perp challenge bans wash trading, self-trading, matched orders and multi-account abuse, and reserves revocation. — [Gate campaign](https://web3.gate.com/campaigns/115)
  - Kalshi's rebate filing excludes fees from self-matching, wash or pre-arranged trading. — [PolyPunter](https://polypunter.com/kalshi-denies-wash-trading-after-repeated-5500-ether-perp-trades-spark-questions/)
- **Academic view.** Fee rebates can incentivize customers to wash trade. — [arXiv: Crypto Wash Trading](https://arxiv.org/pdf/2108.10984)
- **Detection heuristics.** Two signals have been proposed: fee-to-volume ratios, and whether volume stays flat when costs spike (organic volume falls; wash volume does not). These are heuristics, not validated perp-venue methods. — [Ledgermind guide](https://theledgermind.com/wash-trading-detection-methods/); [DEV Community](https://dev.to/boba_bobo_c54aa2b42146177/i-built-a-fake-market-detector-using-dex-trade-fees-1loc)
- **Bancor impermanent loss protection (Jun 19, 2022).** This was a protocol-funded insurance subsidy (IL protection paid in newly minted BNT).
  - Bancor paused it citing "hostile" market conditions and "manipulative behavior" after a spike in BNT minted for IL protection, much of which was sold.
  - Deposits were paused, and withdrawals continued without compensation (sources differ on details).
  - Wallets linked to Celsius and Nexo withdrew large positions; one outlet alleges Celsius collected the IL rewards and shorted BNT (unverified).
  - Sources: [The Block](https://www.theblock.co/post/153049/bancor-dex-pauses-impermanent-loss-protection-amid-market-instability); [Blockworks](https://blockworks.co/bancor-halts-impermanent-loss-safeguard-to-fight-off-hostile-antagonist); [Cointelegraph](https://cointelegraph.com/news/bancor-pauses-impairment-loss-protection-citing-hostile-market-conditions)
- **Compound Proposal 62 (Sep 29, 2021).** This is a reward distributor bug.
  - A one-character `>` vs `>=` error in the upgraded Comptroller let users claim excess COMP. About 280K COMP (about $80M to $90M) was at risk, and realized overpayment estimates range widely (about $50M up to $162M reported).
  - A 7-day governance delay meant there was no fast fix. Proposal 63 halted distribution, Proposal 64 patched the bug (passed about Oct 7), and recovery relied on users voluntarily returning tokens.
  - Sources: [The Block](https://www.theblock.co/news/defi/2021-09-29-compound-bug-comp-risk-misreward-119086); [The Register](https://www.theregister.com/2021/10/01/compound_crypto_bug/); [Blockworks](https://blockworks.co/news/leading-defi-protocol-compound-leaked-over-100-million-in-rewards); [Cointelegraph](https://cointelegraph.com/news/compound-unanimously-pass-proposal-to-repair-bug)

### Inferences (economic and abuse risks specific to easy.perp's funding vault)
- **Hedged carry farming.** A user opens a long on easy.perp (Jupiter) and an equal short on another venue, or long and short through two sybil wallets. They collect the vault-paid funding/borrow for 24h, close, and repeat. Net market risk is near zero and the subsidy is pure profit, as long as the subsidy exceeds trading fees plus the hedge cost. Mitigations:
  - Rebate less than the fee paid (for example, a cap as a fraction of the opening and closing fee), so round trips are unprofitable.
  - Cap rebates per wallet and per identity (Privy user) per day or week, not only per position.
  - Require a minimum hold time, and pay the rebate only after the position has lasted N hours.
  - Exclude positions opened and closed in quick succession.
- **Sybil multiplication.** Privy embedded wallets plus sponsored transaction fees make new wallets free. Per-position caps alone are useless against sybils. Mitigations:
  - Tie caps to verified identity signals (email, OAuth, device).
  - Rate-limit new-account eligibility, for example no rebate in the first X days or until a fee threshold is met.
  - Cluster wallets by funding source and device.
  - Note that sponsoring fees removes the natural spam cost.
- **Funding-direction gaming.** Borrow fees on Jupiter Perps are always paid by the position. On Hyperliquid, funding can be paid or received. A trader can pick the side and market with the highest expected funding at open, or open just before a known spike. Cap the absolute amount per position, and use rates averaged over the window rather than peak hourly rates.
- **Self-dealing via the fee share.** If stakers earn a share of fees, a large staker who is also a farmer can recycle volume. Fee income can look inflated by wash volume that the vault itself subsidizes. Pricing the vault on net (fees minus rebates) per market can reveal this.
- **Bancor lesson.** Paying a subsidy from the fee stream is only sustainable if inflows exceed payouts in stressed markets. Funding spikes during volatile periods, exactly when the subsidy costs most. Hard global payout caps (per day, as a percentage of vault NAV) and a documented pause condition are needed.
- **Compound lesson.** Payout logic bugs are best contained by rate limits and by a pause that does not need a long governance process, while admin changes still go through a timelock. Two distinct powers should exist: a fast "pause-only" guardian and a slow, timelocked "change-parameters" authority.

### Gaps
- I found no official write-ups from Aevo, Vertex, Hyperliquid or Jupiter on how they detected and clawed back rebate or wash farming. The evidence here is mostly program rules and farmer guides.
- No quantified data was found on what share of incentivized perp volume is wash or hedged.

---

## 4. Bank-run and liquidity-mismatch dynamics in staking and insurance pools

### Takeaway
Cooldowns stop instant exits but not informed exits. If stakers can see a loss coming (a pending big payout, a breaker trip, an exploit), they request withdrawal immediately. Drift's insurance fund design is the clearest documented countermeasure: during the cooldown, the unstaker keeps losses and gives up gains. Pauses during crises can also trap stakers indefinitely, as Drift's did after April 2026.

### Cited Findings
- **Drift insurance fund staking cooldown (13 days, older pages say 14).**
  - Gains made during the cooldown are forgone and go to remaining stakers, while a net loss is borne by the unstaker. Only one pending unstake request is allowed per vault.
  - Funds in cooldown remain available to cover bankruptcies and earn no yield.
  - Unstaking is blocked while spot market utilization (or the 1-hour TWAP) is above 80%.
  - Sources: [Drift docs: Insurance Fund Staking](https://docs.drift.trade/insurance-fund/insurance-fund-staking); [Drift: Introducing IF staking](https://www.drift.trade/updates/introducing-insurance-fund-staking)
- **Drift insurance fund after the April 2026 hack.** Stakers could not withdraw until relaunch, and Drift floated using protocol-owned IF assets for recovery, which caused backlash. — [crypto.news](https://crypto.news/drift-says-insurance-fund-untouched-after-attack-withdrawals-to-resume/); [CoinCentral](https://coincentral.com/drift-protocol-says-insurance-fund-deposits-remain-safe-after-280m-exploit/); [Cryptopolitan](https://www.cryptopolitan.com/drift-insurance-stakers-can-withdraw-launch/)
- **Bancor (Jun 2022).** Large depositors (Celsius- and Nexo-linked wallets) withdrew around the IL protection pause, and BNT fell from about $1 to about $0.52 after Celsius froze withdrawals on Jun 13. — [Blockworks](https://blockworks.co/bancor-halts-impermanent-loss-safeguard-to-fight-off-hostile-antagonist); [Forklog](https://forklog.com/en/bancor-protocol-suspends-impermanent-loss-protection/amp)
- **Contagion lock-up.** When Mango was exploited, UXD ($19.9M) and Tulip ($2.5M) had funds stuck in Mango pools for days. A vault that redeposits into another protocol inherits that protocol's run and lock risk. — [Helius](https://helius.dev/blog/solana-hacks)
- **Concentration.** One Solend whale held about 95% of SOL deposits. A single large staker dominating a pool makes withdrawals and governance fragile. — [The Defiant](https://thedefiant.io/news/markets/solend-whale-proposals-freeze-account)

### Inferences
- **7-day cooldown.** easy.perp's cooldown is only effective against loss front-running if, as on Drift, (a) shares in cooldown still absorb losses realized during the cooldown, (b) they forgo fee income, and (c) the exit price is the lower of NAV at request and NAV at withdrawal.
  - Without (a) and (c), a staker who sees a large pending rebate batch or a breaker trip can request exit and leave the remaining stakers with the loss.
  - Pending rebate liabilities computed by the keeper but not yet paid should be deducted from NAV in real time, so no one exits at a stale, inflated NAV.
- Consider pausing new withdrawal requests (not existing ones) while the circuit breaker is tripped, and disclose that rule up front to avoid a Drift-style trust backlash.
- **Liquidity mismatch.** The vault's liability (24h funding reimbursements) arises within hours, while its income (the fee share) accrues gradually. Keep a hot USDC buffer sized to worst-case 24h payouts under per-market caps, and do not deploy vault USDC into other protocols (Mango contagion).
- Cap any single staker's share of the vault, or at least monitor concentration.

### Gaps
- No sourced data was found on Aave Safety Module, Nexus Mutual or HLP withdrawal-lock (cooldown) behaviour during stress events. These are well-known designs but were not verified in this session.
- No empirical study was found quantifying whether cooldowns reduced run-on-the-pool outflows.

---

## 5. Operational failures: admin and deployer keys, signer phishing, front-end compromise, payout bugs

### Takeaway
The largest losses of 2025 and 2026 (Bybit at about $1.46B, Drift at about $280M) did not break smart contracts. They tricked multisig signers into signing malicious transactions, through a tampered signing front end (Bybit) or pre-collected durable-nonce signatures plus a zero timelock (Drift). Payout-calculation bugs (Compound, Crema, Aurory) show that distributor logic needs rate limits and fast pause paths.

### Cited Findings
- **Bybit / Safe{Wallet} (Feb 21, 2025), about $1.4B to $1.5B.**
  - Lazarus compromised a Safe developer's machine (reportedly through social engineering on Feb 4) and injected malicious JavaScript into Safe's AWS S3-hosted front end on Feb 19.
  - Signers saw a normal transaction while the payload altered it (a delegatecall that changed the wallet implementation). The injected code was removed two minutes after execution.
  - Safe says its contracts, front-end source and backend had no vulnerabilities.
  - An analyst noted Subresource Integrity (SRI) would have blocked the modified script.
  - Sources: [BleepingComputer](https://www.bleepingcomputer.com/news/security/lazarus-hacked-bybit-via-a-breached-safe-wallet-developer-machine/); [SlowMist](https://slowmist.medium.com/bybits-1-5-billion-theft-unveiled-safe-wallet-front-end-code-tampered-84b78f0fa9c2); [NCC Group](https://www.nccgroup.com/research/in-depth-technical-analysis-of-the-bybit-hack/); [Report-URI case study](https://report-uri.com/case-studies/bybit); [CACM](https://cacm.acm.org/news/behind-the-bybit-crypto-theft)
- **Drift (Apr 1, 2026).** Signer social engineering, durable nonces and a 0-second timelock led to an admin takeover (see section 1). — [CoinDesk](https://www.coindesk.com/tech/2026/04/02/how-a-solana-feature-designed-for-convenience-let-an-attacker-drain-usd270-million-from-drift); [BlockSec](https://blocksec.com/blog/drift-protocol-incident-multisig-governance-compromise-via-durable-nonce-exploitation)
- **Raydium (Dec 2022).** A Trojan stole the pool owner key, leading to $4.4M of admin-function abuse. — [Helius](https://helius.dev/blog/solana-hacks)
- **Pump.fun (May 2024).** An ex-employee retained withdrawal authority, leading to a $1.9M loss. — [Helius](https://helius.dev/blog/solana-hacks)
- **`@solana/web3.js` (Dec 2024).** A phished npm maintainer account led to a key-exfiltrating backdoor that hit backend and bot keys. — [NVD](https://nvd.nist.gov/vuln/detail/CVE-2024-54134); [Socket](https://socket.dev/blog/supply-chain-attack-solana-web3-js-library)
- **Parcl (Aug 2024).** A DNS hijack of the front end drained connected wallets. — [Helius](https://helius.dev/blog/solana-hacks)
- **Thunder Terminal (Dec 2023).** A third-party database credential leak led to malicious approvals. — [Helius](https://helius.dev/blog/solana-hacks)
- **DEXX (Nov 2024).** A custodial key-export endpoint leaked plaintext keys, causing $21M to $30M of losses. — [Helius](https://helius.dev/blog/solana-hacks)
- **Payout and distributor bugs.**
  - Compound Proposal 62: tens of millions in COMP misdistributed, with a 7-day governance delay before a fix. — [The Block](https://www.theblock.co/news/defi/2021-09-29-compound-bug-comp-risk-misreward-119086)
  - Crema: excess LP fees paid through a fake tick account. — [rekt.news](https://rekt.news/crema-finance-rekt)
  - Aurory: a race condition inflated an off-chain balance (about $830K). — [Helius](https://helius.dev/blog/solana-hacks)
  - GMX v1: an unaudited patch introduced the exploit. — [Halborn](https://www.halborn.com/blog/post/explained-the-gmx-hack-july-2025)

### Inferences (concrete controls for easy.perp)
- **Keeper trust model.** The off-chain keeper computes payouts, so it is effectively an oracle with payout power. Keep its authority narrow:
  - The program enforces per-position, per-market, per-wallet, per-epoch and global caps.
  - The keeper key can only credit rebates up to those caps, never withdraw vault principal or change parameters.
  - Use idempotent payout records (one PDA per position and epoch) to prevent double payment. This addresses the Aurory-style race and the Crema-style replay.
  - Optionally require two independent keepers or a delayed settlement window.
- **Admin and upgrade authority.**
  - Use a multisig (for example, Squads) with a meaningful threshold.
  - Put a non-zero timelock on parameter changes and upgrades (Drift).
  - Signers verify transactions on hardware wallets and independently decode them, not from a single web UI (Bybit).
  - Invalidate durable nonces on signer rotation (Drift).
  - Separate the guardian (pause-only) from the admin.
  - Consider making the program immutable, or using a timelocked upgrade authority, before TVL grows.
- **App-side supply chain.**
  - Use Subresource Integrity (SRI) and a strict Content Security Policy (CSP) on the web app, since Privy embedded wallets sign whatever the front end constructs.
  - Pin npm dependencies with integrity hashes (web3.js).
  - Monitor DNS, and enable registrar lock and DNSSEC (Parcl).
  - Isolate the fee-sponsor (paymaster) key with spend limits. Because the app sponsors fees, a compromised sponsor or front end can push malicious transactions that users sign. Privy transaction policies (allowlisted programs and instructions) limit the damage.
  - Revoke ex-employee access promptly (Pump.fun).
- **Contained payouts.** Since payouts are fee-funded and capped, the realistic worst case from a keeper bug is bounded by the epoch cap plus breaker latency. Size those so that one bad epoch costs much less than the vault buffer.

### Gaps
- I did not verify Bybit's exact loss figure from a primary source. About $1.4B to $1.5B is widely reported; the $1.46B commonly cited figure is from general coverage not fetched here.
- No incident specifically involving Privy embedded wallets or Solana fee-sponsor (paymaster) abuse was found.
- No published case of an off-chain keeper paying out wrong rebate amounts at a perp venue was found. Compound, Crema and Aurory are the closest analogues.
