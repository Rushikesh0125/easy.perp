//! Read-only views of Jupiter Perps accounts. Every read checks the owner program, the account discriminator and
//! the length before touching a byte: a fake account (the Cashio / Crema / Loopscale failure) is rejected here.
//!
//! Layout verified on mainnet on 2026-11-29 (packages/jupiter/scripts/probe-borrow-layout.ts, probe-shorts.ts):
//! - Position: 216 bytes live (the public IDL describes the first 210). owner @8, pool @40, custody @72,
//!   collateralCustody @104, openTime @136, updateTime @144, side @152, price @153, sizeUsd @161, collateralUsd @169,
//!   realisedPnlUsd @177, cumulativeInterestSnapshot @185 (u128).
//! - Custody: 2000 bytes. fundingRateState.cumulativeInterestRate @262 (u128), lastUpdate @278 (i64).
//! - Borrow accrues on the COLLATERAL custody's rate: longs use the asset custody, shorts the USDC custody.
//!   (Checked on live shorts: the USDC custody gives ~0.0007%/h; the asset custody gives nonsense.)

use anchor_lang::prelude::*;

use crate::VaultError;

/// Jupiter Perpetuals program on mainnet.
pub const PERPS_PROGRAM: Pubkey = pubkey!("PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu");
pub const POSITION_DISCRIMINATOR: [u8; 8] = [170, 188, 143, 228, 122, 64, 247, 208];
pub const CUSTODY_DISCRIMINATOR: [u8; 8] = [1, 184, 48, 81, 93, 131, 63, 145];

const POSITION_MIN_LEN: usize = 210;
const CUSTODY_MIN_LEN: usize = 294;
const CUSTODY_CUM_RATE: usize = 262;
const CUSTODY_LAST_UPDATE: usize = 278;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PositionView {
    pub owner: Pubkey,
    pub custody: Pubkey,
    pub collateral_custody: Pubkey,
    pub open_time: i64,
    pub update_time: i64,
    pub size_usd: u64,
    pub interest_snapshot: u128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CustodyView {
    pub cumulative_interest_rate: u128,
    pub last_update: i64,
}

fn pk(d: &[u8], o: usize) -> Pubkey {
    Pubkey::new_from_array(d[o..o + 32].try_into().unwrap())
}
fn i64_at(d: &[u8], o: usize) -> i64 {
    i64::from_le_bytes(d[o..o + 8].try_into().unwrap())
}
fn u64_at(d: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(d[o..o + 8].try_into().unwrap())
}
fn u128_at(d: &[u8], o: usize) -> u128 {
    u128::from_le_bytes(d[o..o + 16].try_into().unwrap())
}

/// Parse raw Position bytes (no owner check; use `position()` for accounts).
pub fn parse_position(d: &[u8]) -> Option<PositionView> {
    if d.len() < POSITION_MIN_LEN || d[..8] != POSITION_DISCRIMINATOR {
        return None;
    }
    Some(PositionView {
        owner: pk(d, 8),
        custody: pk(d, 72),
        collateral_custody: pk(d, 104),
        open_time: i64_at(d, 136),
        update_time: i64_at(d, 144),
        size_usd: u64_at(d, 161),
        interest_snapshot: u128_at(d, 185),
    })
}

pub fn parse_custody(d: &[u8]) -> Option<CustodyView> {
    if d.len() < CUSTODY_MIN_LEN || d[..8] != CUSTODY_DISCRIMINATOR {
        return None;
    }
    Some(CustodyView {
        cumulative_interest_rate: u128_at(d, CUSTODY_CUM_RATE),
        last_update: i64_at(d, CUSTODY_LAST_UPDATE),
    })
}

/// A Jupiter Position account, or None if the account is not (or no longer) a Jupiter Position.
pub fn position(acc: &AccountInfo) -> Option<PositionView> {
    if acc.owner != &PERPS_PROGRAM {
        return None;
    }
    let d = acc.try_borrow_data().ok()?;
    parse_position(&d)
}

/// A Jupiter Custody account. Errors (never None) because a wrong custody is always an attack or a bug.
pub fn custody(acc: &AccountInfo) -> Result<CustodyView> {
    require_keys_eq!(*acc.owner, PERPS_PROGRAM, VaultError::NotJupiterAccount);
    let d = acc.try_borrow_data()?;
    parse_custody(&d).ok_or(error!(VaultError::NotJupiterAccount))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixture(name: &str) -> Vec<u8> {
        fs::read(format!("{}/../../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).expect("fixture (run the probe scripts)")
    }

    #[test]
    fn parses_live_custodies() {
        for sym in ["SOL", "ETH", "BTC", "USDC"] {
            let c = parse_custody(&fixture(&format!("custody_{sym}.bin"))).expect(sym);
            assert!(c.cumulative_interest_rate > 100_000_000, "{sym} rate looks wrong: {}", c.cumulative_interest_rate);
            assert!(c.last_update > 1_700_000_000, "{sym} lastUpdate looks wrong: {}", c.last_update);
        }
    }

    #[test]
    fn parses_live_long_and_short_positions() {
        let usdc = Pubkey::from_str_const("G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa");
        let sol = Pubkey::from_str_const("7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz");
        let long = parse_position(&fixture("position_long_1.bin")).unwrap();
        assert_eq!(long.custody, sol);
        assert_eq!(long.collateral_custody, sol, "longs post the asset as collateral");
        assert!(long.size_usd > 0 && long.open_time > 0 && long.update_time >= long.open_time);
        let short = parse_position(&fixture("position_short_1.bin")).unwrap();
        assert_eq!(short.custody, sol);
        assert_eq!(short.collateral_custody, usdc, "shorts post USDC");
        // The short's snapshot is just below the USDC custody's current rate (borrow accrues on the collateral custody).
        let usdc_rate = parse_custody(&fixture("custody_USDC.bin")).unwrap().cumulative_interest_rate;
        assert!(short.interest_snapshot <= usdc_rate);
    }

    #[test]
    fn rejects_wrong_discriminator_and_short_data() {
        let mut p = fixture("position_long_1.bin");
        p[0] ^= 1;
        assert!(parse_position(&p).is_none());
        assert!(parse_position(&fixture("position_long_1.bin")[..200]).is_none());
        assert!(parse_custody(&fixture("position_long_1.bin")).is_none(), "a position is not a custody");
        assert!(parse_position(&fixture("custody_SOL.bin")).is_none(), "a custody is not a position");
    }
}
