-- Daily Chart: one free contest per UTC day. Entries are drawings relative to the 12:00 UTC price; results are
-- written once, after 16:05 UTC, from Coinbase 15-minute candles read by the server.
CREATE TABLE IF NOT EXISTS daily_entries (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  shape_json TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  err REAL,
  accuracy REAL,
  rank INTEGER,
  PRIMARY KEY (day, user_id)
);
CREATE TABLE IF NOT EXISTS daily_results (
  day TEXT PRIMARY KEY,
  sym TEXT NOT NULL,
  lock_price REAL NOT NULL,
  actual_json TEXT NOT NULL,
  players INTEGER NOT NULL,
  settled_at INTEGER NOT NULL DEFAULT (unixepoch())
);
