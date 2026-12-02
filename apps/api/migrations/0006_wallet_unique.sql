-- One wallet per account: a wallet address can be bound to a single user.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_wallet ON users(wallet) WHERE wallet IS NOT NULL;
-- The global sponsorship budget counts the last 24 hours across all users.
CREATE INDEX IF NOT EXISTS idx_sponsored_time ON sponsored(created_at);
