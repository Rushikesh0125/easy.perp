-- Earn: share-price history for the vault's yield estimate, and stake transactions awaiting the user's signature.
CREATE TABLE IF NOT EXISTS vault_snaps (
  ts INTEGER PRIMARY KEY,
  price REAL NOT NULL,
  total_assets REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS vault_txs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  msg_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
