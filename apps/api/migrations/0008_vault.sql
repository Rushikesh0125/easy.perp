-- Funding vault (Phase 1): the app fee on an open, and each position's coverage lifecycle.
ALTER TABLE orders ADD COLUMN app_fee REAL;
-- cov_state: NULL (no coverage), 'registered', 'settled', 'none' (could not register; fee refunded or pending refund)
ALTER TABLE positions ADD COLUMN cov_state TEXT;
ALTER TABLE positions ADD COLUMN cov_open_time INTEGER;
ALTER TABLE positions ADD COLUMN cov_error TEXT;
