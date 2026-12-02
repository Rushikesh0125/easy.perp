-- Outside wallets (behind EXTERNAL_WALLETS): `wallet` stays the trading wallet everything else reads. The Privy
-- embedded wallet is kept in `embedded_wallet` so the user can switch back.
ALTER TABLE users ADD COLUMN embedded_wallet TEXT;
ALTER TABLE users ADD COLUMN wallet_kind TEXT NOT NULL DEFAULT 'embedded' CHECK (wallet_kind IN ('embedded', 'external'));
UPDATE users SET embedded_wallet = wallet WHERE wallet IS NOT NULL;
