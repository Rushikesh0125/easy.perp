-- Live trading on Jupiter Perps (Phase 5).
ALTER TABLE orders ADD COLUMN market TEXT;
ALTER TABLE orders ADD COLUMN dir TEXT;
ALTER TABLE orders ADD COLUMN coll_usd REAL;
ALTER TABLE orders ADD COLUMN size_usd REAL;
ALTER TABLE orders ADD COLUMN stop REAL;
ALTER TABLE orders ADD COLUMN target REAL;
ALTER TABLE orders ADD COLUMN timed_exit_at INTEGER;
-- sha256 of the transaction message we built; only a signed tx with this exact message is relayed.
ALTER TABLE orders ADD COLUMN msg_hash TEXT;
ALTER TABLE orders ADD COLUMN position_pda TEXT;
-- Size and realised PnL of the on-chain position before this order (same-side positions merge).
ALTER TABLE orders ADD COLUMN base_size REAL;
ALTER TABLE orders ADD COLUMN base_pnl REAL;
ALTER TABLE orders ADD COLUMN submitted_at INTEGER;

ALTER TABLE positions ADD COLUMN dir TEXT;
ALTER TABLE positions ADD COLUMN base_pnl REAL;
ALTER TABLE positions ADD COLUMN pending_kind TEXT;
ALTER TABLE positions ADD COLUMN pending_hash TEXT;
ALTER TABLE positions ADD COLUMN protect_sig TEXT;
ALTER TABLE positions ADD COLUMN close_sig TEXT;
-- What the user must do next: 'protect' (sign TP/SL) or 'close' (timed exit reached).
ALTER TABLE positions ADD COLUMN needs TEXT;

CREATE INDEX idx_orders_idem ON orders(user_id, idem_key);
