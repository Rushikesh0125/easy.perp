//! Pure arithmetic for the vault. No account access, so it is unit-tested on the host (`cargo test`).
//! Rounding always favours the vault: shares and payouts round down, fees and reservations round up.

/// Virtual shares (10^6) and one virtual asset unit: the OpenZeppelin inflation-attack defence. An attacker who
/// donates to an empty vault cannot make a later depositor's shares round to zero without losing far more.
pub const SHARE_OFFSET: u128 = 1_000_000;
/// Share price scale (assets per share × 10^18).
pub const PRICE_SCALE: u128 = 1_000_000_000_000_000_000;
/// Jupiter Perps: borrow fee = (cumulative rate − position snapshot) × sizeUsd / RATE_POWER.
pub const RATE_POWER: u128 = 1_000_000_000;
pub const BPS: u128 = 10_000;
pub const SECONDS_PER_YEAR: u128 = 31_536_000;
pub const DAY: i64 = 86_400;

/// Shares minted for `assets` deposited when the vault's NAV is `nav` and `supply` shares exist. Rounds down.
pub fn shares_for_assets(assets: u64, nav: u64, supply: u128) -> Option<u128> {
    (assets as u128)
        .checked_mul(supply.checked_add(SHARE_OFFSET)?)?
        .checked_div((nav as u128).checked_add(1)?)
}

/// Assets that `shares` are worth. Rounds down.
pub fn assets_for_shares(shares: u128, nav: u64, supply: u128) -> Option<u64> {
    let v = shares
        .checked_mul((nav as u128).checked_add(1)?)?
        .checked_div(supply.checked_add(SHARE_OFFSET)?)?;
    u64::try_from(v).ok()
}

/// Share price × 10^18.
pub fn share_price(nav: u64, supply: u128) -> Option<u128> {
    ((nav as u128).checked_add(1)?)
        .checked_mul(PRICE_SCALE)?
        .checked_div(supply.checked_add(SHARE_OFFSET)?)
}

fn div_ceil(a: u128, b: u128) -> Option<u128> {
    if b == 0 {
        return None;
    }
    a.checked_add(b - 1)?.checked_div(b)
}

/// App fee on a trade's notional (both in USDC base units, 6 decimals). Rounds up, at least 1 unit.
pub fn fee_for(notional: u64, fee_bps: u16) -> Option<u64> {
    let f = div_ceil((notional as u128).checked_mul(fee_bps as u128)?, BPS)?;
    u64::try_from(f.max(1)).ok()
}

/// The most a coverage can ever pay: `size × cap_bps` per year, for one day. Reserved when coverage starts. Rounds up.
pub fn max_payout(size: u64, cap_bps: u16) -> Option<u64> {
    let v = div_ceil(
        (size as u128).checked_mul(cap_bps as u128)?.checked_mul(DAY as u128)?,
        BPS.checked_mul(SECONDS_PER_YEAR)?,
    )?;
    u64::try_from(v).ok()
}

/// Reimbursement for a coverage.
/// - `delta_rate`: custody cumulative rate now minus the position's snapshot at registration (saturating at 0).
/// - `covered_secs`: seconds of the position's life inside the 24h window that we pay for.
/// - `elapsed_secs`: seconds between registration and this checkpoint (the span `delta_rate` was measured over).
///
/// The borrow accrued over `elapsed` is prorated down to `covered` (exact for a constant rate), then capped at
/// `size × cap_bps` per year over `covered`. Rounds down.
pub fn payout(delta_rate: u128, size: u64, covered_secs: i64, elapsed_secs: i64, cap_bps: u16) -> Option<u64> {
    if covered_secs <= 0 || size == 0 {
        return Some(0);
    }
    let elapsed = elapsed_secs.max(1) as u128;
    let covered = (covered_secs as u128).min(elapsed);
    let borrow = delta_rate
        .checked_mul(size as u128)?
        .checked_div(RATE_POWER)?
        .checked_mul(covered)?
        .checked_div(elapsed)?;
    let cap = (size as u128)
        .checked_mul(cap_bps as u128)?
        .checked_mul(covered)?
        .checked_div(BPS.checked_mul(SECONDS_PER_YEAR)?)?;
    u64::try_from(borrow.min(cap)).ok()
}

/// Fee vesting: unvested fees drip into assets linearly until `vest_end`. Returns (released, new_unvested).
pub fn vest(unvested: u64, last_ts: i64, vest_end: i64, now: i64) -> (u64, u64) {
    if unvested == 0 || now <= last_ts {
        return (0, unvested);
    }
    if now >= vest_end {
        return (unvested, 0);
    }
    let span = (vest_end - last_ts) as u128;
    let dt = (now - last_ts) as u128;
    let released = (unvested as u128 * dt / span) as u64;
    (released, unvested - released)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_deposit_and_round_trip() {
        let s = shares_for_assets(1_000_000, 0, 0).unwrap(); // $1 into an empty vault
        assert_eq!(s, 1_000_000_000_000);
        // NAV now $1 with that supply: the shares are worth back (almost exactly) $1, never more.
        let back = assets_for_shares(s, 1_000_000, s).unwrap();
        assert!(back <= 1_000_000 && back >= 999_999);
    }

    #[test]
    fn inflated_nav_never_zeroes_a_deposit_and_never_pays_the_attacker() {
        // In the program a plain token transfer cannot raise NAV (total_assets is a tracked counter), so this is the
        // worst case only if NAV were inflated some other way: attacker holds 1 unit of shares, NAV jumps by $10k.
        let atk = shares_for_assets(1, 0, 0).unwrap();
        let donation = 10_000_000_000u64;
        let nav = 1 + donation;
        let victim = shares_for_assets(5_000_000_000, nav, atk).unwrap();
        assert!(victim > 0, "the victim's deposit must still mint shares");
        let supply = atk + victim;
        let atk_out = assets_for_shares(atk, nav + 5_000_000_000, supply).unwrap();
        assert!(atk_out < donation, "the attacker must lose money: got {atk_out} back after giving {donation}");
    }

    #[test]
    fn fees_round_up_with_a_floor() {
        assert_eq!(fee_for(1_000_000_000, 2), Some(200_000)); // $1000 at 2 bps = $0.20
        assert_eq!(fee_for(1, 2), Some(1));
        assert_eq!(fee_for(12_345_678, 3), Some(3_704)); // 3703.7 -> 3704
    }

    #[test]
    fn reservation_covers_a_full_day_at_the_cap() {
        // $10k at 30%/yr for one day = $8.2191780..., rounded up
        assert_eq!(max_payout(10_000_000_000, 3_000), Some(8_219_179));
        // never below the matching payout cap
        assert!(max_payout(10_000_000_000, 3_000).unwrap() >= payout(u64::MAX as u128, 10_000_000_000, DAY, DAY, 3_000).unwrap());
    }

    #[test]
    fn payout_is_borrow_capped_and_prorated() {
        let size = 10_000_000_000; // $10k
        // 0.0015%/h for 24h -> 0.036% -> $3.60; rate delta = 0.00036 * 1e9 = 360_000
        assert_eq!(payout(360_000, size, DAY, DAY, 3_000), Some(3_600_000));
        // Same rate, but checkpointed late at 48h with only 24h covered: half of the 48h accrual.
        assert_eq!(payout(720_000, size, DAY, 2 * DAY, 3_000), Some(3_600_000));
        // Position closed after 6h, checkpoint at 24h: pay 6/24 of the accrual.
        assert_eq!(payout(360_000, size, 6 * 3600, DAY, 3_000), Some(900_000));
        // Huge borrow spike: capped at 30%/yr for a day = $8.219
        assert_eq!(payout(100_000_000, size, DAY, DAY, 3_000), Some(8_219_178));
        // Nothing covered pays nothing.
        assert_eq!(payout(360_000, size, 0, DAY, 3_000), Some(0));
        // covered can never exceed what was measured
        assert_eq!(payout(360_000, size, 2 * DAY, DAY, 3_000), Some(3_600_000));
    }

    #[test]
    fn vesting_is_linear_and_finishes() {
        assert_eq!(vest(1_000, 0, 100, 50), (500, 500));
        assert_eq!(vest(1_000, 0, 100, 100), (1_000, 0));
        assert_eq!(vest(1_000, 0, 100, 0), (0, 1_000));
        assert_eq!(vest(0, 0, 100, 50), (0, 0));
    }

    #[test]
    fn share_price_moves_only_with_nav_per_share() {
        let p0 = share_price(0, 0).unwrap();
        let s = shares_for_assets(5_000_000, 0, 0).unwrap();
        let p1 = share_price(5_000_000, s).unwrap();
        // a deposit at fair price leaves the price (almost) unchanged
        assert!(p1 >= p0 * 99 / 100 && p1 <= p0 * 101 / 100);
    }
}
