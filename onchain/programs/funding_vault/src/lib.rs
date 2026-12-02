//! easy.perp funding vault, Phase 1 (Jupiter Perps only, fully verifiable on chain).
//!
//! Stakers deposit USDC. Traders pay an app fee inside their own Jupiter open transaction (`collect_fee`). Once
//! the fill is visible on chain, anyone can `register_jup_coverage`: the fee is split between stakers (vesting over
//! 24h) and the treasury, and the position's first 24 hours of Jupiter borrow fees are covered up to a yearly cap.
//! After 24h (or when the position changes, or when the trader closes), anyone can `checkpoint_jup` and
//! `settle_jup_coverage`: the program reads Jupiter's own accounts, computes the borrow, and pays the position
//! owner. No off-chain key can direct a payout; the only privileged keys are governance (admin, param setter,
//! pauser), and they can only move parameters within compile-time bounds.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

pub mod jupiter;
pub mod math;

declare_id!("d1h3kZkq3w1GrwBdvxpnxtCk51VKRPayChjj71PJzw2");

/// Native USDC on Solana (classic SPL Token program).
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

/* ---------- compile-time bounds: no key can set values outside these ---------- */
pub const MIN_FEE_BPS: u16 = 1;
pub const MAX_FEE_BPS: u16 = 10;
pub const MIN_STAKER_SHARE_BPS: u16 = 5_000;
pub const MAX_STAKER_SHARE_BPS: u16 = 9_000;
pub const MAX_CAP_BPS: u16 = 5_000; // 50%/yr
pub const MIN_EPOCH_CAP_BPS: u16 = 10; // 0.1% of assets per day
pub const MAX_EPOCH_CAP_BPS: u16 = 500; // 5% of assets per day
/// Coverage window. A security control (see the stress test): longer windows invite hedged carry farming.
pub const COVER_WINDOW: i64 = math::DAY;
pub const WITHDRAW_COOLDOWN: i64 = 7 * math::DAY;
pub const VEST_PERIOD: i64 = math::DAY;
/// After this long, an unconsumed fee receipt (trade never filled) can be refunded.
pub const FEE_RECEIPT_TTL: i64 = 15 * 60;
pub const MAX_PAUSE: i64 = 3 * math::DAY;
/// Breaker: new coverage stops when the share price falls below 30% of the reference, resumes at 45%.
pub const BREAKER_TRIP_BPS: u128 = 3_000;
pub const BREAKER_RESUME_BPS: u128 = 4_500;
/// New coverage may only reserve up to this share of free assets (assets − existing reservations).
pub const MAX_RESERVE_OF_FREE_BPS: u128 = 5_000;

#[program]
pub mod funding_vault {
    use super::*;

    /* ---------------- governance ---------------- */

    pub fn initialize(ctx: Context<Initialize>, p: Params) -> Result<()> {
        p.check()?;
        let v = &mut ctx.accounts.vault;
        v.admin = ctx.accounts.admin.key();
        v.pending_admin = Pubkey::default();
        v.param_setter = p.param_setter;
        v.pauser = p.pauser;
        v.treasury = ctx.accounts.treasury.key();
        v.vault_usdc = ctx.accounts.vault_usdc.key();
        v.fee_escrow = ctx.accounts.fee_escrow.key();
        v.fee_bps = p.fee_bps;
        v.staker_share_bps = p.staker_share_bps;
        v.epoch_cap_bps = p.epoch_cap_bps;
        v.max_total_assets = p.max_total_assets;
        v.max_position_usd = p.max_position_usd;
        v.breaker_ref_price = math::share_price(0, 0).unwrap();
        v.bump = ctx.bumps.vault;
        v.auth_bump = ctx.bumps.vault_auth;
        Ok(())
    }

    /// Admin (a Squads multisig with a timelock longer than the 7-day cooldown) changes risk parameters.
    pub fn set_params(ctx: Context<AdminOnly>, p: Params) -> Result<()> {
        p.check()?;
        let v = &mut ctx.accounts.vault;
        v.param_setter = p.param_setter;
        v.pauser = p.pauser;
        v.fee_bps = p.fee_bps;
        v.staker_share_bps = p.staker_share_bps;
        v.epoch_cap_bps = p.epoch_cap_bps;
        v.max_total_assets = p.max_total_assets;
        v.max_position_usd = p.max_position_usd;
        Ok(())
    }

    /// The fee lever for the "Balanced" design (2 bps rising toward 10 when funding is hot). Bounded to 1..=10 bps.
    pub fn set_fee_bps(ctx: Context<ParamSetter>, fee_bps: u16) -> Result<()> {
        require!((MIN_FEE_BPS..=MAX_FEE_BPS).contains(&fee_bps), VaultError::OutOfBounds);
        ctx.accounts.vault.fee_bps = fee_bps;
        emit!(FeeChanged { fee_bps });
        Ok(())
    }

    pub fn set_market(ctx: Context<SetMarket>, id: u16, custody: Pubkey, cap_bps: u16, max_covered_usd: u64, paused: bool) -> Result<()> {
        require!(cap_bps <= MAX_CAP_BPS, VaultError::OutOfBounds);
        let m = &mut ctx.accounts.market;
        if m.custody != Pubkey::default() {
            require_keys_eq!(m.custody, custody, VaultError::MarketCustodyFixed);
        }
        m.id = id;
        m.custody = custody;
        m.cap_bps = cap_bps;
        m.max_covered_usd = max_covered_usd;
        m.paused = paused;
        m.bump = ctx.bumps.market;
        Ok(())
    }

    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.vault.pending_admin = new_admin;
        Ok(())
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        v.admin = v.pending_admin;
        v.pending_admin = Pubkey::default();
        Ok(())
    }

    /// Pauser or admin: stops deposits, new fees, new coverage and payouts for up to 72h. Withdrawals keep working.
    pub fn pause(ctx: Context<Pause>, seconds: i64) -> Result<()> {
        require!(seconds > 0 && seconds <= MAX_PAUSE, VaultError::OutOfBounds);
        let v = &mut ctx.accounts.vault;
        let k = ctx.accounts.signer.key();
        require!(k == v.pauser || k == v.admin, VaultError::Unauthorized);
        let until = Clock::get()?.unix_timestamp + seconds;
        v.paused_until = v.paused_until.max(until);
        emit!(Paused { until: v.paused_until });
        Ok(())
    }

    pub fn unpause(ctx: Context<AdminOnly>) -> Result<()> {
        ctx.accounts.vault.paused_until = 0;
        emit!(Paused { until: 0 });
        Ok(())
    }

    /// Move USDC that reached the vault account outside the program's accounting (stray transfers) to the treasury.
    pub fn sync_excess(ctx: Context<SyncExcess>) -> Result<()> {
        let v = &ctx.accounts.vault;
        let tracked = v.total_assets.checked_add(v.unvested_fees).ok_or(VaultError::Math)?;
        let excess = ctx.accounts.vault_usdc.amount.saturating_sub(tracked);
        if excess > 0 {
            pay_from(&ctx.accounts.vault_usdc, &ctx.accounts.treasury, &ctx.accounts.vault_auth, &ctx.accounts.token_program, v.auth_bump, excess)?;
        }
        Ok(())
    }

    /* ---------------- stakers ---------------- */

    pub fn deposit(ctx: Context<Deposit>, assets: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &mut ctx.accounts.vault;
        require!(!v.is_paused(now), VaultError::Paused);
        v.accrue(now);
        require!(assets > 0, VaultError::ZeroAmount);
        require!(v.total_assets.checked_add(assets).ok_or(VaultError::Math)? <= v.max_total_assets, VaultError::TvlCap);
        let shares = math::shares_for_assets(assets, v.nav(), v.total_shares).ok_or(VaultError::Math)?;
        require!(shares > 0, VaultError::ZeroShares);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.staker_usdc.to_account_info(),
                    to: ctx.accounts.vault_usdc.to_account_info(),
                    authority: ctx.accounts.staker.to_account_info(),
                },
            ),
            assets,
        )?;
        v.total_assets += assets;
        v.total_shares = v.total_shares.checked_add(shares).ok_or(VaultError::Math)?;
        let s = &mut ctx.accounts.stake;
        if s.owner == Pubkey::default() {
            s.owner = ctx.accounts.staker.key();
            s.bump = ctx.bumps.stake;
        }
        s.shares = s.shares.checked_add(shares).ok_or(VaultError::Math)?;
        emit!(Deposited { staker: s.owner, assets, shares });
        Ok(())
    }

    /// Lock shares for withdrawal. Their value now is frozen; after the cooldown the staker gets the LOWER of that
    /// value and the value at completion, so losses during the cooldown still hit them and gains do not.
    pub fn request_withdraw(ctx: Context<StakerOp>, shares: u128) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &mut ctx.accounts.vault;
        v.accrue(now);
        let s = &mut ctx.accounts.stake;
        require!(s.locked_shares == 0, VaultError::WithdrawPending);
        require!(shares > 0 && shares <= s.shares, VaultError::ZeroShares);
        s.locked_shares = shares;
        s.value_at_request = math::assets_for_shares(shares, v.nav(), v.total_shares).ok_or(VaultError::Math)?;
        s.unlock_ts = now + WITHDRAW_COOLDOWN;
        emit!(WithdrawRequested { staker: s.owner, shares, value: s.value_at_request, unlock_ts: s.unlock_ts });
        Ok(())
    }

    pub fn cancel_withdraw(ctx: Context<StakerOp>) -> Result<()> {
        let s = &mut ctx.accounts.stake;
        require!(s.locked_shares > 0, VaultError::NoWithdraw);
        s.locked_shares = 0;
        s.value_at_request = 0;
        s.unlock_ts = 0;
        Ok(())
    }

    pub fn complete_withdraw(ctx: Context<CompleteWithdraw>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &mut ctx.accounts.vault;
        v.accrue(now);
        let s = &mut ctx.accounts.stake;
        require!(s.locked_shares > 0, VaultError::NoWithdraw);
        require!(now >= s.unlock_ts, VaultError::CooldownActive);
        let value_now = math::assets_for_shares(s.locked_shares, v.nav(), v.total_shares).ok_or(VaultError::Math)?;
        let pay = value_now.min(s.value_at_request);
        // Reserved liabilities stay in the vault: a staker can never withdraw money already promised to traders.
        require!(pay <= v.total_assets.saturating_sub(v.reserved), VaultError::InsufficientFree);
        pay_from(&ctx.accounts.vault_usdc, &ctx.accounts.staker_usdc, &ctx.accounts.vault_auth, &ctx.accounts.token_program, v.auth_bump, pay)?;
        v.total_assets -= pay;
        v.total_shares -= s.locked_shares;
        s.shares -= s.locked_shares;
        let shares = s.locked_shares;
        s.locked_shares = 0;
        s.value_at_request = 0;
        s.unlock_ts = 0;
        v.update_breaker();
        emit!(Withdrawn { staker: s.owner, shares, assets: pay });
        Ok(())
    }

    /// Anyone can add USDC to stakers' income (e.g. a fee sweep). It vests over 24h and never mints shares.
    pub fn deposit_fees(ctx: Context<DepositFees>, amount: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(amount > 0, VaultError::ZeroAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.from_usdc.to_account_info(),
                    to: ctx.accounts.vault_usdc.to_account_info(),
                    authority: ctx.accounts.payer.to_account_info(),
                },
            ),
            amount,
        )?;
        ctx.accounts.vault.add_income(now, amount);
        Ok(())
    }

    /* ---------------- traders ---------------- */

    /// Runs inside the trader's own Jupiter open transaction (built by the app). Moves the fee into escrow under a
    /// receipt keyed by the Jupiter PositionRequest. The fee only becomes income once the fill is proven on chain.
    pub fn collect_fee(ctx: Context<CollectFee>, market_id: u16, request_key: Pubkey, notional_usd: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &ctx.accounts.vault;
        require!(!v.is_paused(now), VaultError::Paused);
        require!(!ctx.accounts.market.paused, VaultError::MarketPaused);
        require!(notional_usd > 0 && notional_usd <= v.max_position_usd, VaultError::OutOfBounds);
        let fee = math::fee_for(notional_usd, v.fee_bps).ok_or(VaultError::Math)?;
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.payer_usdc.to_account_info(),
                    to: ctx.accounts.fee_escrow.to_account_info(),
                    authority: ctx.accounts.payer.to_account_info(),
                },
            ),
            fee,
        )?;
        let r = &mut ctx.accounts.receipt;
        r.payer = ctx.accounts.payer.key();
        r.payer_usdc = ctx.accounts.payer_usdc.key();
        r.market_id = market_id;
        r.request_key = request_key;
        r.notional_usd = notional_usd;
        r.fee = fee;
        r.created_ts = now;
        r.bump = ctx.bumps.receipt;
        emit!(FeeCollected { payer: r.payer, request_key, market_id, notional_usd, fee });
        Ok(())
    }

    /// The trade never filled (or was never registered): after 15 minutes anyone can return the fee.
    pub fn refund_fee(ctx: Context<RefundFee>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let r = &ctx.accounts.receipt;
        require!(now >= r.created_ts + FEE_RECEIPT_TTL, VaultError::ReceiptNotExpired);
        let bump = ctx.accounts.vault.auth_bump;
        pay_from(&ctx.accounts.fee_escrow, &ctx.accounts.payer_usdc, &ctx.accounts.vault_auth, &ctx.accounts.token_program, bump, r.fee)?;
        emit!(FeeRefunded { payer: r.payer, request_key: r.request_key, fee: r.fee });
        Ok(())
    }

    /// Permissionless. Proves the fill from Jupiter's Position account, consumes the receipt, splits the fee, and
    /// starts 24h coverage with the position's own interest snapshot. Reserves the coverage's maximum payout.
    pub fn register_jup_coverage(ctx: Context<RegisterJup>, open_time: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &mut ctx.accounts.vault;
        require!(!v.is_paused(now), VaultError::Paused);
        v.accrue(now);
        v.update_breaker();
        require!(!v.breaker_tripped, VaultError::BreakerTripped);
        let m = &mut ctx.accounts.market;
        require!(!m.paused, VaultError::MarketPaused);
        let r = &ctx.accounts.receipt;
        require!(r.market_id == m.id, VaultError::WrongMarket);

        let pos = jupiter::position(&ctx.accounts.position).ok_or(error!(VaultError::NotJupiterAccount))?;
        require_keys_eq!(pos.owner, r.payer, VaultError::NotPositionOwner);
        require_keys_eq!(pos.custody, m.custody, VaultError::WrongMarket);
        require_keys_eq!(pos.collateral_custody, ctx.accounts.collateral_custody.key(), VaultError::WrongCustody);
        jupiter::custody(&ctx.accounts.collateral_custody)?; // owner + discriminator
        require!(pos.size_usd > 0, VaultError::PositionClosed);
        // The position must have been opened or changed after the fee was paid: this ties the fee to the fill.
        require!(pos.update_time >= r.created_ts, VaultError::FillBeforeFee);
        // The coverage PDA is seeded with the caller's open_time; it must be the position's real one.
        require!(open_time == pos.open_time, VaultError::WrongCoverage);

        let size = r.notional_usd.min(pos.size_usd);
        let reserve = math::max_payout(size, m.cap_bps).ok_or(VaultError::Math)?;
        require!(m.covered_usd.checked_add(size).ok_or(VaultError::Math)? <= m.max_covered_usd, VaultError::MarketFull);
        let free = v.total_assets.saturating_sub(v.reserved) as u128;
        require!((reserve as u128) * math::BPS <= free * MAX_RESERVE_OF_FREE_BPS, VaultError::InsufficientFree);

        // Fee split: stakers' part vests in the vault, the rest goes to the treasury.
        let stakers = ((r.fee as u128) * (v.staker_share_bps as u128) / math::BPS) as u64;
        let treasury = r.fee - stakers;
        let bump = v.auth_bump;
        if stakers > 0 {
            pay_from(&ctx.accounts.fee_escrow, &ctx.accounts.vault_usdc, &ctx.accounts.vault_auth, &ctx.accounts.token_program, bump, stakers)?;
        }
        if treasury > 0 {
            pay_from(&ctx.accounts.fee_escrow, &ctx.accounts.treasury, &ctx.accounts.vault_auth, &ctx.accounts.token_program, bump, treasury)?;
        }
        v.add_income(now, stakers);
        v.reserved = v.reserved.checked_add(reserve).ok_or(VaultError::Math)?;
        m.covered_usd += size;

        let c = &mut ctx.accounts.coverage;
        c.trader = pos.owner;
        c.position = ctx.accounts.position.key();
        c.collateral_custody = pos.collateral_custody;
        c.market_id = m.id;
        c.size_usd = size;
        c.start_snapshot = pos.interest_snapshot;
        c.open_time = pos.open_time;
        c.start_ts = pos.update_time;
        c.reserved = reserve;
        c.status = CoverageStatus::Active as u8;
        c.rent_payer = ctx.accounts.cranker.key();
        c.bump = ctx.bumps.coverage;
        emit!(CoverageRegistered { position: c.position, trader: c.trader, market_id: m.id, size_usd: size, reserved: reserve });
        Ok(())
    }

    /// Records what the coverage owes. Allowed when the 24h window is over, when the position has changed or closed,
    /// or early when the trader signs (the app bundles this into the trader's own close transaction).
    pub fn checkpoint_jup(ctx: Context<CheckpointJup>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let c = &mut ctx.accounts.coverage;
        require!(c.status == CoverageStatus::Active as u8, VaultError::WrongStatus);
        require_keys_eq!(ctx.accounts.collateral_custody.key(), c.collateral_custody, VaultError::WrongCustody);
        let cust = jupiter::custody(&ctx.accounts.collateral_custody)?;

        let window_end = c.start_ts + COVER_WINDOW;
        // Is the position still the same one, unchanged since registration?
        let live = jupiter::position(&ctx.accounts.position);
        let unchanged = matches!(live, Some(p) if p.owner == c.trader && p.open_time == c.open_time
            && p.update_time == c.start_ts && p.size_usd >= c.size_usd);
        let trader_signed = ctx.accounts.signer.key() == c.trader;
        require!(now >= window_end || !unchanged || trader_signed, VaultError::WindowOpen);

        // When did the covered life end? Unchanged: now. Changed but still readable: its last update. Gone: now.
        let end_life = match live {
            Some(p) if !unchanged && p.open_time == c.open_time && p.update_time > c.start_ts => p.update_time,
            _ => now,
        };
        let covered = end_life.min(window_end) - c.start_ts;
        let elapsed = now - c.start_ts;
        let delta = cust.cumulative_interest_rate.saturating_sub(c.start_snapshot);
        let cap_bps = ctx.accounts.market.cap_bps;
        let owed = math::payout(delta, c.size_usd, covered, elapsed, cap_bps).ok_or(VaultError::Math)?;
        c.owed = owed.min(c.reserved);
        c.end_ts = now;
        c.status = CoverageStatus::Checkpointed as u8;
        emit!(CoverageCheckpointed { position: c.position, owed: c.owed, covered_secs: covered, elapsed_secs: elapsed });
        Ok(())
    }

    /// Pays a checkpointed coverage to the position owner. The breaker, the daily payout cap and the pause are all
    /// checked here, inline, so nobody can settle around them.
    pub fn settle_jup_coverage(ctx: Context<SettleJup>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &mut ctx.accounts.vault;
        require!(!v.is_paused(now), VaultError::Paused);
        v.accrue(now);
        let c = &ctx.accounts.coverage;
        require!(c.status == CoverageStatus::Checkpointed as u8, VaultError::WrongStatus);
        let epoch = now / math::DAY;
        if epoch != v.epoch_id {
            v.epoch_id = epoch;
            v.epoch_paid = 0;
        }
        let cap = ((v.total_assets as u128) * (v.epoch_cap_bps as u128) / math::BPS) as u64;
        require!(v.epoch_paid.checked_add(c.owed).ok_or(VaultError::Math)? <= cap, VaultError::EpochCapReached);
        if c.owed > 0 {
            pay_from(&ctx.accounts.vault_usdc, &ctx.accounts.trader_usdc, &ctx.accounts.vault_auth, &ctx.accounts.token_program, v.auth_bump, c.owed)?;
        }
        v.total_assets -= c.owed;
        v.epoch_paid += c.owed;
        v.reserved = v.reserved.saturating_sub(c.reserved);
        let m = &mut ctx.accounts.market;
        m.covered_usd = m.covered_usd.saturating_sub(c.size_usd);
        v.update_breaker();
        emit!(CoverageSettled { position: c.position, trader: c.trader, paid: c.owed });
        Ok(())
    }
}

/* ======================= helpers ======================= */

fn pay_from<'info>(
    from: &Account<'info, TokenAccount>,
    to: &Account<'info, TokenAccount>,
    auth: &UncheckedAccount<'info>,
    token_program: &Program<'info, Token>,
    auth_bump: u8,
    amount: u64,
) -> Result<()> {
    let seeds: &[&[u8]] = &[b"vault_auth", &[auth_bump]];
    token::transfer(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            Transfer { from: from.to_account_info(), to: to.to_account_info(), authority: auth.to_account_info() },
            &[seeds],
        ),
        amount,
    )
}

impl Vault {
    pub fn is_paused(&self, now: i64) -> bool {
        now < self.paused_until
    }
    /// NAV for pricing shares: tracked assets minus what is already promised to traders.
    pub fn nav(&self) -> u64 {
        self.total_assets.saturating_sub(self.reserved)
    }
    /// Release vested fees into assets.
    pub fn accrue(&mut self, now: i64) {
        let (released, left) = math::vest(self.unvested_fees, self.vest_last_ts, self.vest_end_ts, now);
        self.total_assets += released;
        self.unvested_fees = left;
        self.vest_last_ts = now;
    }
    /// New income: vest it, together with whatever is still unvested, over the next 24h (so it can't be sandwiched).
    pub fn add_income(&mut self, now: i64, amount: u64) {
        self.accrue(now);
        self.unvested_fees += amount;
        self.vest_last_ts = now;
        self.vest_end_ts = now + VEST_PERIOD;
    }
    pub fn update_breaker(&mut self) {
        let p = math::share_price(self.nav(), self.total_shares).unwrap_or(0);
        let r = self.breaker_ref_price;
        if !self.breaker_tripped && p * math::BPS < r * BREAKER_TRIP_BPS {
            self.breaker_tripped = true;
            emit!(BreakerChanged { tripped: true, price: p });
        } else if self.breaker_tripped && p * math::BPS >= r * BREAKER_RESUME_BPS {
            self.breaker_tripped = false;
            emit!(BreakerChanged { tripped: false, price: p });
        }
    }
}

/* ======================= state ======================= */

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
    pub param_setter: Pubkey,
    pub pauser: Pubkey,
    pub treasury: Pubkey,
    pub vault_usdc: Pubkey,
    pub fee_escrow: Pubkey,
    pub fee_bps: u16,
    pub staker_share_bps: u16,
    pub epoch_cap_bps: u16,
    pub max_total_assets: u64,
    pub max_position_usd: u64,
    /// Staker assets (principal + vested fees − payouts). Tracked, never read from the token balance.
    pub total_assets: u64,
    pub unvested_fees: u64,
    pub vest_last_ts: i64,
    pub vest_end_ts: i64,
    pub total_shares: u128,
    /// Maximum payouts still owed on open coverage.
    pub reserved: u64,
    pub breaker_ref_price: u128,
    pub breaker_tripped: bool,
    pub paused_until: i64,
    pub epoch_id: i64,
    pub epoch_paid: u64,
    pub bump: u8,
    pub auth_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub id: u16,
    /// Jupiter asset custody (SOL, ETH or BTC). Positions must match it.
    pub custody: Pubkey,
    pub cap_bps: u16,
    pub max_covered_usd: u64,
    pub covered_usd: u64,
    pub paused: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Stake {
    pub owner: Pubkey,
    pub shares: u128,
    pub locked_shares: u128,
    pub value_at_request: u64,
    pub unlock_ts: i64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct FeeReceipt {
    pub payer: Pubkey,
    pub payer_usdc: Pubkey,
    pub market_id: u16,
    pub request_key: Pubkey,
    pub notional_usd: u64,
    pub fee: u64,
    pub created_ts: i64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct JupCoverage {
    pub trader: Pubkey,
    pub position: Pubkey,
    pub collateral_custody: Pubkey,
    pub market_id: u16,
    pub size_usd: u64,
    pub start_snapshot: u128,
    pub open_time: i64,
    pub start_ts: i64,
    pub reserved: u64,
    pub owed: u64,
    pub end_ts: i64,
    pub status: u8,
    pub rent_payer: Pubkey,
    pub bump: u8,
}

#[repr(u8)]
pub enum CoverageStatus {
    Active = 0,
    Checkpointed = 1,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct Params {
    pub param_setter: Pubkey,
    pub pauser: Pubkey,
    pub fee_bps: u16,
    pub staker_share_bps: u16,
    pub epoch_cap_bps: u16,
    pub max_total_assets: u64,
    pub max_position_usd: u64,
}

impl Params {
    fn check(&self) -> Result<()> {
        require!((MIN_FEE_BPS..=MAX_FEE_BPS).contains(&self.fee_bps), VaultError::OutOfBounds);
        require!((MIN_STAKER_SHARE_BPS..=MAX_STAKER_SHARE_BPS).contains(&self.staker_share_bps), VaultError::OutOfBounds);
        require!((MIN_EPOCH_CAP_BPS..=MAX_EPOCH_CAP_BPS).contains(&self.epoch_cap_bps), VaultError::OutOfBounds);
        require!(self.max_total_assets > 0 && self.max_position_usd > 0, VaultError::OutOfBounds);
        Ok(())
    }
}

/* ======================= accounts ======================= */

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Vault::INIT_SPACE, seeds = [b"vault"], bump)]
    pub vault: Account<'info, Vault>,
    /// CHECK: PDA that owns the vault's token accounts; signs only via the program.
    #[account(seeds = [b"vault_auth"], bump)]
    pub vault_auth: UncheckedAccount<'info>,
    #[account(address = USDC_MINT)]
    pub usdc_mint: Account<'info, Mint>,
    #[account(init, payer = admin, seeds = [b"vault_usdc"], bump, token::mint = usdc_mint, token::authority = vault_auth)]
    pub vault_usdc: Account<'info, TokenAccount>,
    #[account(init, payer = admin, seeds = [b"fee_escrow"], bump, token::mint = usdc_mint, token::authority = vault_auth)]
    pub fee_escrow: Account<'info, TokenAccount>,
    #[account(token::mint = usdc_mint)]
    pub treasury: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump, has_one = admin @ VaultError::Unauthorized)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump, constraint = vault.pending_admin == new_admin.key() @ VaultError::Unauthorized)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct ParamSetter<'info> {
    pub param_setter: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump, has_one = param_setter @ VaultError::Unauthorized)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct Pause<'info> {
    pub signer: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
#[instruction(id: u16)]
pub struct SetMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [b"vault"], bump = vault.bump, has_one = admin @ VaultError::Unauthorized)]
    pub vault: Account<'info, Vault>,
    #[account(init_if_needed, payer = admin, space = 8 + Market::INIT_SPACE, seeds = [b"market", id.to_le_bytes().as_ref()], bump)]
    pub market: Account<'info, Market>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SyncExcess<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [b"vault"], bump = vault.bump, has_one = admin @ VaultError::Unauthorized, has_one = vault_usdc, has_one = treasury)]
    pub vault: Account<'info, Vault>,
    /// CHECK: PDA signer.
    #[account(seeds = [b"vault_auth"], bump = vault.auth_bump)]
    pub vault_auth: UncheckedAccount<'info>,
    #[account(mut)]
    pub vault_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub treasury: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub staker: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump, has_one = vault_usdc)]
    pub vault: Account<'info, Vault>,
    #[account(init_if_needed, payer = staker, space = 8 + Stake::INIT_SPACE, seeds = [b"stake", staker.key().as_ref()], bump)]
    pub stake: Account<'info, Stake>,
    #[account(mut, token::mint = USDC_MINT, token::authority = staker)]
    pub staker_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub vault_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct StakerOp<'info> {
    pub staker: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(mut, seeds = [b"stake", staker.key().as_ref()], bump = stake.bump, constraint = stake.owner == staker.key() @ VaultError::Unauthorized)]
    pub stake: Account<'info, Stake>,
}

#[derive(Accounts)]
pub struct CompleteWithdraw<'info> {
    pub staker: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump, has_one = vault_usdc)]
    pub vault: Account<'info, Vault>,
    #[account(mut, seeds = [b"stake", staker.key().as_ref()], bump = stake.bump, constraint = stake.owner == staker.key() @ VaultError::Unauthorized)]
    pub stake: Account<'info, Stake>,
    /// CHECK: PDA signer.
    #[account(seeds = [b"vault_auth"], bump = vault.auth_bump)]
    pub vault_auth: UncheckedAccount<'info>,
    #[account(mut)]
    pub vault_usdc: Account<'info, TokenAccount>,
    #[account(mut, token::mint = USDC_MINT, token::authority = staker)]
    pub staker_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct DepositFees<'info> {
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump, has_one = vault_usdc)]
    pub vault: Account<'info, Vault>,
    #[account(mut, token::mint = USDC_MINT, token::authority = payer)]
    pub from_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub vault_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(market_id: u16, request_key: Pubkey)]
pub struct CollectFee<'info> {
    /// The trader. Also pays the receipt's rent (never the app's fee payer).
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"vault"], bump = vault.bump, has_one = fee_escrow)]
    pub vault: Account<'info, Vault>,
    #[account(seeds = [b"market", market_id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(init, payer = payer, space = 8 + FeeReceipt::INIT_SPACE, seeds = [b"fee", request_key.as_ref()], bump)]
    pub receipt: Account<'info, FeeReceipt>,
    #[account(mut, token::mint = USDC_MINT, token::authority = payer)]
    pub payer_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub fee_escrow: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RefundFee<'info> {
    #[account(seeds = [b"vault"], bump = vault.bump, has_one = fee_escrow)]
    pub vault: Account<'info, Vault>,
    #[account(mut, close = payer, seeds = [b"fee", receipt.request_key.as_ref()], bump = receipt.bump, has_one = payer, has_one = payer_usdc)]
    pub receipt: Account<'info, FeeReceipt>,
    /// CHECK: receives the receipt's rent back; must be the receipt's payer (has_one).
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer_usdc: Account<'info, TokenAccount>,
    /// CHECK: PDA signer.
    #[account(seeds = [b"vault_auth"], bump = vault.auth_bump)]
    pub vault_auth: UncheckedAccount<'info>,
    #[account(mut)]
    pub fee_escrow: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(open_time: i64)]
pub struct RegisterJup<'info> {
    /// Anyone (the app's crank). Pays the coverage account's rent and gets it back at settlement.
    #[account(mut)]
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [b"vault"], bump = vault.bump, has_one = vault_usdc, has_one = fee_escrow, has_one = treasury)]
    pub vault: Account<'info, Vault>,
    #[account(mut, seeds = [b"market", receipt.market_id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, close = payer, seeds = [b"fee", receipt.request_key.as_ref()], bump = receipt.bump, has_one = payer)]
    pub receipt: Account<'info, FeeReceipt>,
    /// CHECK: the receipt's payer (has_one); receives the receipt rent back.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
    /// CHECK: Jupiter Position, verified in the handler (owner program, discriminator, fields).
    pub position: UncheckedAccount<'info>,
    /// CHECK: the position's collateral custody, verified in the handler (key, owner program, discriminator).
    pub collateral_custody: UncheckedAccount<'info>,
    /// Keyed by (position, open_time): a reused position address gets a new coverage, never the old one's.
    #[account(init, payer = cranker, space = 8 + JupCoverage::INIT_SPACE,
        seeds = [b"jcover", position.key().as_ref(), &open_time.to_le_bytes()], bump)]
    pub coverage: Account<'info, JupCoverage>,
    /// CHECK: PDA signer.
    #[account(seeds = [b"vault_auth"], bump = vault.auth_bump)]
    pub vault_auth: UncheckedAccount<'info>,
    #[account(mut)]
    pub fee_escrow: Account<'info, TokenAccount>,
    #[account(mut)]
    pub vault_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub treasury: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CheckpointJup<'info> {
    /// Anyone. If it is the trader, the coverage may be checkpointed before 24h (their own close).
    pub signer: Signer<'info>,
    #[account(seeds = [b"market", coverage.market_id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"jcover", coverage.position.as_ref(), &coverage.open_time.to_le_bytes()], bump = coverage.bump)]
    pub coverage: Account<'info, JupCoverage>,
    /// CHECK: must be the covered position's address; may be closed or reused, which the handler handles.
    #[account(address = coverage.position)]
    pub position: UncheckedAccount<'info>,
    /// CHECK: verified in the handler against the coverage record, owner program and discriminator.
    pub collateral_custody: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct SettleJup<'info> {
    #[account(mut, seeds = [b"vault"], bump = vault.bump, has_one = vault_usdc)]
    pub vault: Account<'info, Vault>,
    #[account(mut, seeds = [b"market", coverage.market_id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, close = rent_payer, seeds = [b"jcover", coverage.position.as_ref(), &coverage.open_time.to_le_bytes()], bump = coverage.bump, has_one = rent_payer)]
    pub coverage: Account<'info, JupCoverage>,
    /// CHECK: whoever paid the coverage rent (has_one); gets it back.
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
    /// CHECK: PDA signer.
    #[account(seeds = [b"vault_auth"], bump = vault.auth_bump)]
    pub vault_auth: UncheckedAccount<'info>,
    #[account(mut)]
    pub vault_usdc: Account<'info, TokenAccount>,
    /// The payout always goes to the Jupiter position's owner, read from Jupiter at registration.
    #[account(mut, token::mint = USDC_MINT, token::authority = coverage.trader)]
    pub trader_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

/* ======================= events & errors ======================= */

#[event]
pub struct Deposited { pub staker: Pubkey, pub assets: u64, pub shares: u128 }
#[event]
pub struct WithdrawRequested { pub staker: Pubkey, pub shares: u128, pub value: u64, pub unlock_ts: i64 }
#[event]
pub struct Withdrawn { pub staker: Pubkey, pub shares: u128, pub assets: u64 }
#[event]
pub struct FeeCollected { pub payer: Pubkey, pub request_key: Pubkey, pub market_id: u16, pub notional_usd: u64, pub fee: u64 }
#[event]
pub struct FeeRefunded { pub payer: Pubkey, pub request_key: Pubkey, pub fee: u64 }
#[event]
pub struct FeeChanged { pub fee_bps: u16 }
#[event]
pub struct CoverageRegistered { pub position: Pubkey, pub trader: Pubkey, pub market_id: u16, pub size_usd: u64, pub reserved: u64 }
#[event]
pub struct CoverageCheckpointed { pub position: Pubkey, pub owed: u64, pub covered_secs: i64, pub elapsed_secs: i64 }
#[event]
pub struct CoverageSettled { pub position: Pubkey, pub trader: Pubkey, pub paid: u64 }
#[event]
pub struct Paused { pub until: i64 }
#[event]
pub struct BreakerChanged { pub tripped: bool, pub price: u128 }

#[error_code]
pub enum VaultError {
    #[msg("value outside the allowed bounds")]
    OutOfBounds,
    #[msg("not allowed for this signer")]
    Unauthorized,
    #[msg("the vault is paused")]
    Paused,
    #[msg("this market is paused")]
    MarketPaused,
    #[msg("amount must be greater than zero")]
    ZeroAmount,
    #[msg("this deposit would mint zero shares")]
    ZeroShares,
    #[msg("the vault is at its size cap")]
    TvlCap,
    #[msg("a withdrawal is already pending")]
    WithdrawPending,
    #[msg("no withdrawal is pending")]
    NoWithdraw,
    #[msg("the withdrawal cooldown has not ended")]
    CooldownActive,
    #[msg("not enough free assets (the rest is reserved for traders)")]
    InsufficientFree,
    #[msg("the fee receipt has not expired yet")]
    ReceiptNotExpired,
    #[msg("not a Jupiter Perps account of the expected type")]
    NotJupiterAccount,
    #[msg("the position does not belong to the fee payer")]
    NotPositionOwner,
    #[msg("wrong market")]
    WrongMarket,
    #[msg("wrong custody account")]
    WrongCustody,
    #[msg("wrong coverage account")]
    WrongCoverage,
    #[msg("the position is closed")]
    PositionClosed,
    #[msg("the position was last updated before the fee was paid")]
    FillBeforeFee,
    #[msg("this market's coverage is full")]
    MarketFull,
    #[msg("new coverage is paused by the loss breaker")]
    BreakerTripped,
    #[msg("the coverage window is still open")]
    WindowOpen,
    #[msg("coverage is not in the right state")]
    WrongStatus,
    #[msg("today's payout cap is reached; settle tomorrow")]
    EpochCapReached,
    #[msg("a market's custody can't be changed")]
    MarketCustodyFixed,
    #[msg("arithmetic overflow")]
    Math,
}
