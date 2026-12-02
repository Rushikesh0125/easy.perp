-- Crowd: pseudonymous handles, shared trade ideas (drawn shapes) and who took them.
ALTER TABLE users ADD COLUMN handle TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle ON users(handle);

CREATE TABLE IF NOT EXISTS ideas (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  market TEXT NOT NULL CHECK (market IN ('SOL', 'ETH', 'BTC')),
  dir TEXT NOT NULL CHECK (dir IN ('up', 'down')),
  -- [{t, r}]: t hours after posting, r = price / p0. Validated by checkIdeaShape (core).
  shape_json TEXT NOT NULL,
  horizon_h REAL NOT NULL,
  -- Live price when posted, read by the server (never sent by the client).
  p0 REAL NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_ideas_time ON ideas(created_at);
CREATE INDEX IF NOT EXISTS idx_ideas_user ON ideas(user_id, created_at);

CREATE TABLE IF NOT EXISTS idea_takes (
  idea_id TEXT NOT NULL REFERENCES ideas(id),
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (idea_id, user_id)
);

-- Leaderboard reads closed receipts by time.
CREATE INDEX IF NOT EXISTS idx_receipts_closed ON receipts(closed_at);
