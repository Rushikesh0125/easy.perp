-- Phoenix Perps. Phoenix keeps positions, resting orders and attached exits itself, so we store only the
-- transactions we build (for the relay's exact-message check) and what they were for.
CREATE TABLE phx_txs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  -- register | open | close | cancel | withdraw
  kind TEXT NOT NULL,
  idem_key TEXT,
  market TEXT,
  dir TEXT,
  details_json TEXT,
  msg_hash TEXT NOT NULL,
  -- prepared | sent | failed
  state TEXT NOT NULL DEFAULT 'prepared',
  tx_sig TEXT,
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_phx_txs_user ON phx_txs(user_id, created_at);
CREATE UNIQUE INDEX idx_phx_txs_idem ON phx_txs(user_id, idem_key) WHERE idem_key IS NOT NULL;
