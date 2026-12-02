//! Integration tests for the funding vault: the compiled program (target/deploy/funding_vault.so) runs in LiteSVM,
//! with REAL Jupiter Perps account bytes from mainnet (onchain/fixtures) loaded at Jupiter-owned addresses.
//! Build the program first: `anchor build` in onchain/.

use litesvm::LiteSVM;
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_address::Address;
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const PROGRAM: Address = Address::from_str_const("d1h3kZkq3w1GrwBdvxpnxtCk51VKRPayChjj71PJzw2");
const USDC: Address = Address::from_str_const("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const TOKEN: Address = Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SYSTEM: Address = Address::from_str_const("11111111111111111111111111111111");
const PERPS: Address = Address::from_str_const("PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu");
const SOL_CUSTODY: Address = Address::from_str_const("7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz");
const USDC_CUSTODY: Address = Address::from_str_const("G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa");
const DAY: i64 = 86_400;
const MARKET: u16 = 1;

/* ---------------- encoding helpers ---------------- */

fn disc(name: &str) -> [u8; 8] {
    Sha256::digest(format!("global:{name}").as_bytes())[..8].try_into().unwrap()
}
struct Args(Vec<u8>);
impl Args {
    fn new(ix: &str) -> Self {
        Args(disc(ix).to_vec())
    }
    fn u16(mut self, v: u16) -> Self {
        self.0.extend(v.to_le_bytes());
        self
    }
    fn u64(mut self, v: u64) -> Self {
        self.0.extend(v.to_le_bytes());
        self
    }
    fn i64(mut self, v: i64) -> Self {
        self.0.extend(v.to_le_bytes());
        self
    }
    fn u128(mut self, v: u128) -> Self {
        self.0.extend(v.to_le_bytes());
        self
    }
    fn key(mut self, k: &Address) -> Self {
        self.0.extend(k.as_ref());
        self
    }
    fn bool(mut self, b: bool) -> Self {
        self.0.push(b as u8);
        self
    }
}
fn w(k: Address) -> AccountMeta {
    AccountMeta::new(k, false)
}
fn r(k: Address) -> AccountMeta {
    AccountMeta::new_readonly(k, false)
}
fn ws(k: Address) -> AccountMeta {
    AccountMeta::new(k, true)
}
fn rs(k: Address) -> AccountMeta {
    AccountMeta::new_readonly(k, true)
}
fn pda(seeds: &[&[u8]]) -> Address {
    Address::find_program_address(seeds, &PROGRAM).0
}

fn mint_data() -> Vec<u8> {
    let mut d = vec![0u8; 82];
    d[0] = 1; // mint authority: Some
    d[44] = 6; // decimals
    d[45] = 1; // initialized
    d
}
fn token_data(owner: &Address, amount: u64) -> Vec<u8> {
    let mut d = vec![0u8; 165];
    d[..32].copy_from_slice(USDC.as_ref());
    d[32..64].copy_from_slice(owner.as_ref());
    d[64..72].copy_from_slice(&amount.to_le_bytes());
    d[108] = 1; // initialized
    d
}
fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).expect("fixture")
}
fn u64_at(d: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(d[o..o + 8].try_into().unwrap())
}
fn u128_at(d: &[u8], o: usize) -> u128 {
    u128::from_le_bytes(d[o..o + 16].try_into().unwrap())
}

/* ---------------- test environment ---------------- */

struct T {
    svm: LiteSVM,
    admin: Keypair,
    pauser: Keypair,
    setter: Keypair,
    staker: Keypair,
    trader: Keypair,
    crank: Keypair,
    staker_usdc: Address,
    trader_usdc: Address,
    treasury: Address,
    vault: Address,
    auth: Address,
    vault_usdc: Address,
    escrow: Address,
    market: Address,
}

impl T {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let so = format!("{}/../target/deploy/funding_vault.so", env!("CARGO_MANIFEST_DIR"));
        svm.add_program_from_file(PROGRAM, so).expect("run `anchor build` in onchain/ first");
        let [admin, pauser, setter, staker, trader, crank] = std::array::from_fn(|_| Keypair::new());
        for k in [&admin, &pauser, &setter, &staker, &trader, &crank] {
            svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
        }
        svm.set_account(USDC, Account { lamports: 1_000_000_000, data: mint_data(), owner: TOKEN, executable: false, rent_epoch: 0 }).unwrap();
        let mut t = T {
            staker_usdc: Keypair::new().pubkey(),
            trader_usdc: Keypair::new().pubkey(),
            treasury: Keypair::new().pubkey(),
            vault: pda(&[b"vault"]),
            auth: pda(&[b"vault_auth"]),
            vault_usdc: pda(&[b"vault_usdc"]),
            escrow: pda(&[b"fee_escrow"]),
            market: pda(&[b"market", &MARKET.to_le_bytes()]),
            svm,
            admin,
            pauser,
            setter,
            staker,
            trader,
            crank,
        };
        t.token(t.staker_usdc, &t.staker.pubkey(), 1_000_000_000_000); // $1M
        t.token(t.trader_usdc, &t.trader.pubkey(), 1_000_000_000); // $1k
        t.token(t.treasury, &Keypair::new().pubkey(), 0);
        t.set_time(1_800_000_000);
        t
    }
    fn token(&mut self, at: Address, owner: &Address, amount: u64) {
        self.svm
            .set_account(at, Account { lamports: 2_039_280, data: token_data(owner, amount), owner: TOKEN, executable: false, rent_epoch: 0 })
            .unwrap();
    }
    fn balance(&self, at: &Address) -> u64 {
        u64_at(&self.svm.get_account(at).unwrap().data, 64)
    }
    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }
    fn set_time(&mut self, ts: i64) {
        let mut c = self.svm.get_sysvar::<Clock>();
        c.unix_timestamp = ts;
        self.svm.set_sysvar(&c);
    }
    fn warp(&mut self, secs: i64) {
        let n = self.now();
        self.set_time(n + secs);
        self.svm.expire_blockhash();
    }
    fn send(&mut self, ix: Instruction, signers: &[&Keypair]) -> Result<(), String> {
        let tx = Transaction::new(signers, Message::new(&[ix], Some(&signers[0].pubkey())), self.svm.latest_blockhash());
        let res = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        res.map(|_| ()).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))
    }
    fn vault_u64(&self, off: usize) -> u64 {
        u64_at(&self.svm.get_account(&self.vault).unwrap().data, off)
    }
    fn total_assets(&self) -> u64 {
        self.vault_u64(254)
    }
    fn unvested(&self) -> u64 {
        self.vault_u64(262)
    }
    fn reserved(&self) -> u64 {
        self.vault_u64(302)
    }

    /* ---- instructions ---- */
    fn initialize(&mut self) {
        let a = Args::new("initialize")
            .key(&self.setter.pubkey())
            .key(&self.pauser.pubkey())
            .u16(2)
            .u16(7_000)
            .u16(100)
            .u64(10_000_000_000_000)
            .u64(100_000_000_000);
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &a.0,
            vec![ws(self.admin.pubkey()), w(self.vault), r(self.auth), r(USDC), w(self.vault_usdc), w(self.escrow), r(self.treasury), r(TOKEN), r(SYSTEM)],
        );
        let admin = self.admin.insecure_clone();
        self.send(ix, &[&admin]).unwrap();
        self.set_market(SOL_CUSTODY, 3_000, 10_000_000_000_000, false).unwrap();
    }
    fn set_market(&mut self, custody: Address, cap: u16, max: u64, paused: bool) -> Result<(), String> {
        let a = Args::new("set_market").u16(MARKET).key(&custody).u16(cap).u64(max).bool(paused);
        let ix = Instruction::new_with_bytes(PROGRAM, &a.0, vec![ws(self.admin.pubkey()), r(self.vault), w(self.market), r(SYSTEM)]);
        let admin = self.admin.insecure_clone();
        self.send(ix, &[&admin])
    }
    fn deposit(&mut self, assets: u64) -> Result<(), String> {
        let s = self.staker.pubkey();
        let stake = pda(&[b"stake", s.as_ref()]);
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &Args::new("deposit").u64(assets).0,
            vec![ws(s), w(self.vault), w(stake), w(self.staker_usdc), w(self.vault_usdc), r(TOKEN), r(SYSTEM)],
        );
        let k = self.staker.insecure_clone();
        self.send(ix, &[&k])
    }
    fn stake_shares(&self) -> (u128, u128, u64) {
        let d = self.svm.get_account(&pda(&[b"stake", self.staker.pubkey().as_ref()])).unwrap().data;
        (u128_at(&d, 40), u128_at(&d, 56), u64_at(&d, 72))
    }
    fn request_withdraw(&mut self, shares: u128) -> Result<(), String> {
        let s = self.staker.pubkey();
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &Args::new("request_withdraw").u128(shares).0,
            vec![rs(s), w(self.vault), w(pda(&[b"stake", s.as_ref()]))],
        );
        let k = self.staker.insecure_clone();
        self.send(ix, &[&k])
    }
    fn complete_withdraw(&mut self) -> Result<(), String> {
        let s = self.staker.pubkey();
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &Args::new("complete_withdraw").0,
            vec![rs(s), w(self.vault), w(pda(&[b"stake", s.as_ref()])), r(self.auth), w(self.vault_usdc), w(self.staker_usdc), r(TOKEN)],
        );
        let k = self.staker.insecure_clone();
        self.send(ix, &[&k])
    }
    fn collect_fee(&mut self, request_key: Address, notional: u64) -> Result<(), String> {
        let p = self.trader.pubkey();
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &Args::new("collect_fee").u16(MARKET).key(&request_key).u64(notional).0,
            vec![ws(p), r(self.vault), r(self.market), w(pda(&[b"fee", request_key.as_ref()])), w(self.trader_usdc), w(self.escrow), r(TOKEN), r(SYSTEM)],
        );
        let k = self.trader.insecure_clone();
        self.send(ix, &[&k])
    }
    fn refund_fee(&mut self, request_key: Address) -> Result<(), String> {
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &Args::new("refund_fee").0,
            vec![r(self.vault), w(pda(&[b"fee", request_key.as_ref()])), w(self.trader.pubkey()), w(self.trader_usdc), r(self.auth), w(self.escrow), r(TOKEN)],
        );
        let k = self.crank.insecure_clone();
        self.send(ix, &[&k])
    }
    /// Put a Jupiter Position (real mainnet bytes, edited) at `at`, owned by `owner_program`.
    fn position(&mut self, at: Address, owner_program: Address, f: impl FnOnce(&mut Vec<u8>)) {
        let mut d = fixture("position_long_1.bin");
        d[8..40].copy_from_slice(self.trader.pubkey().as_ref());
        f(&mut d);
        self.svm.set_account(at, Account { lamports: 2_000_000, data: d, owner: owner_program, executable: false, rent_epoch: 0 }).unwrap();
    }
    /// Put the real SOL custody at its mainnet address with the cumulative interest rate set to `rate`.
    fn custody(&mut self, at: Address, file: &str, owner_program: Address, rate: u128) {
        let mut d = fixture(file);
        d[262..278].copy_from_slice(&rate.to_le_bytes());
        self.svm.set_account(at, Account { lamports: 20_000_000, data: d, owner: owner_program, executable: false, rent_epoch: 0 }).unwrap();
    }
    fn register(&mut self, request_key: Address, position: Address, coll: Address, open_time: i64) -> Result<(), String> {
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &Args::new("register_jup_coverage").i64(open_time).0,
            vec![
                ws(self.crank.pubkey()),
                w(self.vault),
                w(self.market),
                w(pda(&[b"fee", request_key.as_ref()])),
                w(self.trader.pubkey()),
                r(position),
                r(coll),
                w(pda(&[b"jcover", position.as_ref(), &open_time.to_le_bytes()])),
                r(self.auth),
                w(self.escrow),
                w(self.vault_usdc),
                w(self.treasury),
                r(TOKEN),
                r(SYSTEM),
            ],
        );
        let k = self.crank.insecure_clone();
        self.send(ix, &[&k])
    }
    fn checkpoint(&mut self, signer: &Keypair, position: Address, open_time: i64, coll: Address) -> Result<(), String> {
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &Args::new("checkpoint_jup").0,
            vec![rs(signer.pubkey()), r(self.market), w(pda(&[b"jcover", position.as_ref(), &open_time.to_le_bytes()])), r(position), r(coll)],
        );
        self.send(ix, &[signer])
    }
    fn settle(&mut self, position: Address, open_time: i64) -> Result<(), String> {
        let ix = Instruction::new_with_bytes(
            PROGRAM,
            &Args::new("settle_jup_coverage").0,
            vec![
                w(self.vault),
                w(self.market),
                w(pda(&[b"jcover", position.as_ref(), &open_time.to_le_bytes()])),
                w(self.crank.pubkey()),
                r(self.auth),
                w(self.vault_usdc),
                w(self.trader_usdc),
                r(TOKEN),
            ],
        );
        let k = self.crank.insecure_clone();
        self.send(ix, &[&k])
    }
    fn coverage_u64(&self, position: Address, open_time: i64, off: usize) -> u64 {
        u64_at(&self.svm.get_account(&pda(&[b"jcover", position.as_ref(), &open_time.to_le_bytes()])).unwrap().data, off)
    }

    /// A funded vault, a $10k fee-paid long whose fill is on chain, coverage registered. Returns (request, position, open_time, start_rate).
    fn covered_long(&mut self) -> (Address, Address, i64, u128) {
        self.initialize();
        self.deposit(100_000_000_000).unwrap(); // $100k
        let rk = Keypair::new().pubkey();
        self.collect_fee(rk, 10_000_000_000).unwrap(); // $10k at 2 bps = $2
        let pos = Keypair::new().pubkey();
        let now = self.now();
        let rate: u128 = 1_087_613_616; // the live SOL custody rate when the fixture was taken
        self.position(pos, PERPS, |d| {
            d[136..144].copy_from_slice(&now.to_le_bytes()); // openTime
            d[144..152].copy_from_slice(&now.to_le_bytes()); // updateTime (filled after the fee)
            d[161..169].copy_from_slice(&10_000_000_000u64.to_le_bytes()); // sizeUsd $10k
            d[185..201].copy_from_slice(&rate.to_le_bytes()); // snapshot = custody rate at fill
        });
        self.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, rate);
        self.register(rk, pos, SOL_CUSTODY, now).unwrap();
        (rk, pos, now, rate)
    }
}

fn expect_err(r: Result<(), String>, code: &str) {
    let e = r.expect_err(&format!("expected {code}"));
    assert!(e.contains(code), "expected {code}, got:\n{e}");
}

/* ================= tests ================= */

#[test]
fn full_cycle_fee_coverage_payout() {
    let mut t = T::new();
    let (_rk, pos, open, rate) = t.covered_long();
    // Fee split on registration: $2 fee -> $1.40 to stakers (vesting), $0.60 to the treasury.
    assert_eq!(t.balance(&t.escrow), 0);
    assert_eq!(t.balance(&t.treasury), 600_000);
    assert_eq!(t.unvested(), 1_400_000);
    // The maximum payout ($10k at 30%/yr for a day) is reserved immediately.
    assert_eq!(t.reserved(), 8_219_179);

    // 24h later Jupiter's SOL rate has risen by 0.036% (0.0015%/h): borrow on $10k = $3.60.
    t.warp(DAY);
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, rate + 360_000);
    t.checkpoint(&t.crank.insecure_clone(), pos, open, SOL_CUSTODY).unwrap();
    assert_eq!(t.coverage_u64(pos, open, 154), 3_600_000);
    let before = t.balance(&t.trader_usdc);
    t.settle(pos, open).unwrap();
    assert_eq!(t.balance(&t.trader_usdc) - before, 3_600_000, "the trader is reimbursed $3.60");
    assert_eq!(t.reserved(), 0, "the reservation is released");
    // Stakers: $100k + $1.40 vested fee − $3.60 payout.
    assert_eq!(t.total_assets(), 100_000_000_000 + 1_400_000 - 3_600_000);
    assert!(t.svm.get_account(&pda(&[b"jcover", pos.as_ref(), &open.to_le_bytes()])).map_or(true, |a| a.lamports == 0), "coverage closed");
    // It can't be settled twice.
    assert!(t.settle(pos, open).is_err());
}

#[test]
fn payout_is_capped_at_the_yearly_cap() {
    let mut t = T::new();
    let (_, pos, open, rate) = t.covered_long();
    t.warp(DAY);
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, rate + 100_000_000); // a 10% borrow spike in a day
    t.checkpoint(&t.crank.insecure_clone(), pos, open, SOL_CUSTODY).unwrap();
    assert_eq!(t.coverage_u64(pos, open, 154), 8_219_178, "capped at 30%/yr for one day");
}

#[test]
fn third_party_cannot_checkpoint_early_but_the_trader_can() {
    let mut t = T::new();
    let (_, pos, open, rate) = t.covered_long();
    t.warp(6 * 3600);
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, rate + 90_000);
    expect_err(t.checkpoint(&t.crank.insecure_clone(), pos, open, SOL_CUSTODY), "WindowOpen");
    // The trader closing their own position (the app bundles this into the close transaction).
    t.checkpoint(&t.trader.insecure_clone(), pos, open, SOL_CUSTODY).unwrap();
    assert_eq!(t.coverage_u64(pos, open, 154), 900_000, "6h of borrow: $0.90");
}

#[test]
fn a_changed_position_is_paid_only_for_its_covered_life() {
    let mut t = T::new();
    let (_, pos, open, rate) = t.covered_long();
    // The position was cut to half after 6h (a take-profit), and nobody checkpointed until 24h.
    let changed_at = open + 6 * 3600;
    t.position(pos, PERPS, |d| {
        d[136..144].copy_from_slice(&open.to_le_bytes());
        d[144..152].copy_from_slice(&changed_at.to_le_bytes());
        d[161..169].copy_from_slice(&5_000_000_000u64.to_le_bytes());
        d[185..201].copy_from_slice(&(rate + 90_000).to_le_bytes());
    });
    t.warp(DAY);
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, rate + 360_000);
    t.checkpoint(&t.crank.insecure_clone(), pos, open, SOL_CUSTODY).unwrap();
    // 6h of the 24h accrual on the registered $10k: $3.60 × 6/24.
    assert_eq!(t.coverage_u64(pos, open, 154), 900_000);
}

#[test]
fn register_rejects_fake_and_mismatched_jupiter_accounts() {
    let mut t = T::new();
    t.initialize();
    t.deposit(100_000_000_000).unwrap();
    let now = t.now();
    let good = |d: &mut Vec<u8>| {
        d[136..144].copy_from_slice(&now.to_le_bytes());
        d[144..152].copy_from_slice(&now.to_le_bytes());
        d[161..169].copy_from_slice(&10_000_000_000u64.to_le_bytes());
    };
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, 1_000_000_000);
    t.custody(USDC_CUSTODY, "custody_USDC.bin", PERPS, 1_000_000_000);

    // A "position" owned by some other program, with perfect bytes.
    let rk = Keypair::new().pubkey();
    t.collect_fee(rk, 10_000_000_000).unwrap();
    let fake = Keypair::new().pubkey();
    t.position(fake, SYSTEM, good);
    expect_err(t.register(rk, fake, SOL_CUSTODY, now), "NotJupiterAccount");

    // Someone else's position.
    let other = Keypair::new().pubkey();
    t.position(other, PERPS, |d| {
        good(d);
        d[8..40].copy_from_slice(Keypair::new().pubkey().as_ref());
    });
    expect_err(t.register(rk, other, SOL_CUSTODY, now), "NotPositionOwner");

    // A position last updated before the fee was paid (not this trade's fill).
    let stale = Keypair::new().pubkey();
    t.position(stale, PERPS, |d| {
        good(d);
        d[144..152].copy_from_slice(&(now - 60).to_le_bytes());
    });
    expect_err(t.register(rk, stale, SOL_CUSTODY, now), "FillBeforeFee");

    // The wrong custody for its interest (a long's collateral is SOL, not USDC).
    let pos = Keypair::new().pubkey();
    t.position(pos, PERPS, good);
    expect_err(t.register(rk, pos, USDC_CUSTODY, now), "WrongCustody");

    // A fake custody at the right address.
    t.custody(SOL_CUSTODY, "custody_SOL.bin", SYSTEM, 1_000_000_000);
    expect_err(t.register(rk, pos, SOL_CUSTODY, now), "NotJupiterAccount");
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, 1_000_000_000);

    // A made-up open time (which would create a second coverage for the same position).
    expect_err(t.register(rk, pos, SOL_CUSTODY, now + 1), "WrongCoverage");

    // And the real thing works, once.
    t.register(rk, pos, SOL_CUSTODY, now).unwrap();
    assert!(t.register(rk, pos, SOL_CUSTODY, now).is_err(), "the receipt is consumed");
}

#[test]
fn unfilled_fee_is_refunded_only_after_expiry() {
    let mut t = T::new();
    t.initialize();
    let rk = Keypair::new().pubkey();
    let before = t.balance(&t.trader_usdc);
    t.collect_fee(rk, 10_000_000_000).unwrap();
    assert_eq!(before - t.balance(&t.trader_usdc), 2_000_000);
    expect_err(t.refund_fee(rk), "ReceiptNotExpired");
    t.warp(15 * 60);
    t.refund_fee(rk).unwrap();
    assert_eq!(t.balance(&t.trader_usdc), before, "fee returned");
    assert!(t.refund_fee(rk).is_err(), "no double refund");
}

#[test]
fn withdrawals_wait_seven_days_and_bear_losses_meanwhile() {
    let mut t = T::new();
    let (_, pos, open, rate) = t.covered_long();
    let (shares, _, _) = t.stake_shares();
    t.request_withdraw(shares / 2).unwrap();
    let (_, locked, value_at_request) = t.stake_shares();
    assert_eq!(locked, shares / 2);
    expect_err(t.complete_withdraw(), "CooldownActive");
    // A payout lands during the cooldown.
    t.warp(DAY);
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, rate + 360_000);
    t.checkpoint(&t.crank.insecure_clone(), pos, open, SOL_CUSTODY).unwrap();
    t.settle(pos, open).unwrap();
    t.warp(6 * DAY);
    let before = t.balance(&t.staker_usdc);
    t.complete_withdraw().unwrap();
    let got = t.balance(&t.staker_usdc) - before;
    assert!(got <= value_at_request, "never more than the value at request");
    assert!(got > 49_990_000_000 && got < 50_001_000_000, "about half the vault: {got}");
}

#[test]
fn pause_stops_new_money_but_not_withdrawal_requests_and_expires() {
    let mut t = T::new();
    t.initialize();
    t.deposit(1_000_000_000).unwrap();
    let ix = Instruction::new_with_bytes(PROGRAM, &Args::new("pause").i64(3600).0, vec![rs(t.pauser.pubkey()), w(t.vault)]);
    let p = t.pauser.insecure_clone();
    t.send(ix, &[&p]).unwrap();
    expect_err(t.deposit(1_000_000), "Paused");
    let (shares, _, _) = t.stake_shares();
    t.request_withdraw(shares).unwrap();
    // A pause longer than 72h is refused; an outsider can't pause at all.
    let ix = Instruction::new_with_bytes(PROGRAM, &Args::new("pause").i64(4 * DAY).0, vec![rs(t.pauser.pubkey()), w(t.vault)]);
    expect_err(t.send(ix, &[&p]), "OutOfBounds");
    let x = Keypair::new();
    t.svm.airdrop(&x.pubkey(), 1_000_000_000).unwrap();
    let ix = Instruction::new_with_bytes(PROGRAM, &Args::new("pause").i64(60).0, vec![rs(x.pubkey()), w(t.vault)]);
    expect_err(t.send(ix, &[&x]), "Unauthorized");
    t.warp(3601);
    t.svm.airdrop(&t.staker.pubkey(), 1).ok();
    // still has a pending withdrawal; a fresh deposit from the same staker works again after the pause
    assert!(t.deposit(1_000_000).is_ok(), "pause expired");
}

#[test]
fn daily_payout_cap_holds_payouts_for_the_next_day() {
    let mut t = T::new();
    t.initialize();
    t.deposit(1_000_000_000).unwrap(); // a small $1k vault: 1%/day cap = $10
    // Three $10k positions, each owed $3.60 -> the third exceeds $10 today.
    let rate: u128 = 1_000_000_000;
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, rate);
    let mut covs = vec![];
    for _ in 0..3 {
        let rk = Keypair::new().pubkey();
        t.collect_fee(rk, 10_000_000_000).unwrap();
        let pos = Keypair::new().pubkey();
        let now = t.now();
        t.position(pos, PERPS, |d| {
            d[136..144].copy_from_slice(&now.to_le_bytes());
            d[144..152].copy_from_slice(&now.to_le_bytes());
            d[161..169].copy_from_slice(&10_000_000_000u64.to_le_bytes());
            d[185..201].copy_from_slice(&rate.to_le_bytes());
        });
        t.register(rk, pos, SOL_CUSTODY, now).unwrap();
        covs.push((pos, now));
    }
    t.warp(DAY);
    t.custody(SOL_CUSTODY, "custody_SOL.bin", PERPS, rate + 360_000);
    for (pos, open) in &covs {
        t.checkpoint(&t.crank.insecure_clone(), *pos, *open, SOL_CUSTODY).unwrap();
    }
    t.settle(covs[0].0, covs[0].1).unwrap();
    t.settle(covs[1].0, covs[1].1).unwrap();
    expect_err(t.settle(covs[2].0, covs[2].1), "EpochCapReached");
    t.warp(DAY);
    t.settle(covs[2].0, covs[2].1).unwrap();
}

#[test]
fn governance_is_bounded() {
    let mut t = T::new();
    t.initialize();
    let set_fee = |t: &mut T, k: &Keypair, bps: u16| {
        let ix = Instruction::new_with_bytes(PROGRAM, &Args::new("set_fee_bps").u16(bps).0, vec![rs(k.pubkey()), w(t.vault)]);
        t.send(ix, &[k])
    };
    let s = t.setter.insecure_clone();
    set_fee(&mut t, &s, 10).unwrap();
    expect_err(set_fee(&mut t, &s, 11), "OutOfBounds");
    expect_err(set_fee(&mut t, &s, 0), "OutOfBounds");
    let a = t.admin.insecure_clone();
    expect_err(set_fee(&mut t, &a, 5), "Unauthorized");
    expect_err(t.set_market(SOL_CUSTODY, 6_000, 1, false), "OutOfBounds");
    expect_err(t.set_market(USDC_CUSTODY, 3_000, 1, false), "MarketCustodyFixed");
}

#[test]
fn deposits_respect_the_size_cap_and_never_mint_zero() {
    let mut t = T::new();
    t.initialize();
    expect_err(t.deposit(0), "ZeroAmount");
    expect_err(t.deposit(10_000_000_000_001), "TvlCap");
    t.deposit(1).unwrap(); // even 1 unit mints shares (virtual-share offset)
    assert!(t.stake_shares().0 > 0);
}
