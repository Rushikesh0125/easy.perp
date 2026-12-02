-- easy.perp schema v1 (see PLAN.md, "Data model").
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  privy_id TEXT UNIQUE,
  wallet TEXT,
  mode_pref TEXT NOT NULL DEFAULT 'dark',
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE predictions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  market TEXT NOT NULL,
  input_mode TEXT NOT NULL CHECK (input_mode IN ('draw', 'updown')),
  path_json TEXT NOT NULL,
  horizon_h REAL NOT NULL,
  dir TEXT NOT NULL CHECK (dir IN ('up', 'down')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  idem_key TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  prediction_id TEXT REFERENCES predictions(id),
  kind TEXT NOT NULL CHECK (kind IN ('open', 'limit', 'tpsl', 'close', 'cancel')),
  state TEXT NOT NULL CHECK (state IN ('confirm', 'funds', 'submitted', 'waiting', 'filled', 'failed', 'refunded', 'cancelled')),
  quote_json TEXT,
  request_pda TEXT,
  tx_sig TEXT,
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE positions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT REFERENCES orders(id),
  market TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long', 'short')),
  position_pda TEXT,
  entry REAL NOT NULL,
  size_usd REAL NOT NULL,
  collateral REAL NOT NULL,
  sl REAL,
  tp REAL,
  liq REAL,
  timed_exit_at INTEGER,
  state TEXT NOT NULL CHECK (state IN ('open', 'exit', 'closed')),
  opened_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE receipts (
  id TEXT PRIMARY KEY,
  position_id TEXT NOT NULL UNIQUE REFERENCES positions(id),
  exit REAL NOT NULL,
  reason TEXT NOT NULL,
  price_result REAL NOT NULL,
  fees REAL NOT NULL,
  borrow REAL NOT NULL,
  net REAL NOT NULL,
  returned REAL NOT NULL,
  est_net REAL,
  diff REAL,
  tx_sig TEXT,
  closed_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE practice_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  scenario_id TEXT NOT NULL,
  variant TEXT NOT NULL,
  net REAL NOT NULL,
  streak INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX idx_orders_user ON orders(user_id, created_at);
CREATE INDEX idx_positions_user ON positions(user_id, state);
