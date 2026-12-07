-- Live dip entries. The wallet signs the entry (and the exit and target that follow it) now, as durable-nonce
-- transactions; OrderWatch sends the entry when the price reaches the dip. An armed order stays in state
-- 'confirm' with armed_at set until it fires ('submitted'), is cancelled, or expires ('cancelled').
ALTER TABLE orders ADD COLUMN entry_mode TEXT;
ALTER TABLE orders ADD COLUMN trigger_price REAL;
ALTER TABLE orders ADD COLUMN armed_tx TEXT;
ALTER TABLE orders ADD COLUMN protect_tx TEXT;
ALTER TABLE orders ADD COLUMN protect_hash TEXT;
ALTER TABLE orders ADD COLUMN armed_at INTEGER;
ALTER TABLE orders ADD COLUMN expires_at INTEGER;
ALTER TABLE orders ADD COLUMN fire_attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_orders_armed ON orders(user_id, armed_at);

-- The one-time setup of a wallet's two nonce accounts: hash of the message we prepared, for the relay check.
ALTER TABLE users ADD COLUMN nonce_hash TEXT;
