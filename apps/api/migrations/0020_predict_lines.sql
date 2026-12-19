-- Prediction markets, second shape: draw-the-line markets (draw the price path), replacing the plain Up/Down markets
-- of 0019. 0019 only ever held play money on local test databases, so its markets, entries, balances and ledger are
-- cleared and everyone starts again from the free grant.
DROP TABLE IF EXISTS pm_entries;
DROP TABLE IF EXISTS pm_markets;
DELETE FROM pm_ledger;
DELETE FROM pm_accounts;

-- One row per market that was joined.
CREATE TABLE IF NOT EXISTS pm_markets (
  id TEXT PRIMARY KEY,
  -- always 'line' for now
  type TEXT NOT NULL,
  sym TEXT NOT NULL,
  len INTEGER NOT NULL,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  -- settled | void
  outcome TEXT,
  start_price REAL,
  end_price REAL,
  -- the real path (JSON) and the median accuracy
  actual_json TEXT,
  median REAL,
  pot INTEGER,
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
  side TEXT NOT NULL CHECK (side = 'line'),
  amount INTEGER NOT NULL CHECK (amount > 0),
  -- the drawing (JSON), then its score
  shape_json TEXT,
  accuracy REAL,
  rank INTEGER,
  payout INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (market_id, user_id)
);
CREATE INDEX IF NOT EXISTS pm_entries_user ON pm_entries (user_id, created_at);
