-- What the funding vault paid back for a position's first 24h of borrow fees (USD), shown on positions and receipts.
ALTER TABLE positions ADD COLUMN cov_paid REAL;
