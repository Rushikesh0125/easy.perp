-- Sponsored (fee-paid) transactions, for per-user rate limits and auditing.
CREATE TABLE sponsored (
  sig TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_sponsored_user ON sponsored(user_id, created_at);
