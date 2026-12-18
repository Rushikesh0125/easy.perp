-- Up/Down prediction markets, kept off chain for now. Money is integer micro-dollars. Every change to a balance has a
-- ledger row, so balances can be rebuilt and checked: balance = SUM(ledger.amount) per user.
CREATE TABLE IF NOT EXISTS pm_accounts (
  user_id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  -- Last free top-up (play money), epoch ms.
  granted_at INTEGER
);
CREATE TABLE IF NOT EXISTS pm_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  -- grant | stake | payout | refund | fee (user_id '__house__')
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  market_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX IF NOT EXISTS pm_ledger_user ON pm_ledger (user_id, id);
-- One row per market that anyone joined; created with the first entry, settled once after the end.
CREATE TABLE IF NOT EXISTS pm_markets (
  id TEXT PRIMARY KEY,
  sym TEXT NOT NULL,
  len INTEGER NOT NULL,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  -- up | down | flat | void
  outcome TEXT,
  start_price REAL,
  end_price REAL,
  up_total INTEGER,
  down_total INTEGER,
  fee INTEGER,
  players INTEGER,
  -- Random per settle attempt: only the attempt that flipped status writes payouts.
  settle_key TEXT,
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS pm_markets_due ON pm_markets (status, end_at);
CREATE TABLE IF NOT EXISTS pm_entries (
  market_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('up', 'down')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  payout INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (market_id, user_id)
);
CREATE INDEX IF NOT EXISTS pm_entries_user ON pm_entries (user_id, created_at);
