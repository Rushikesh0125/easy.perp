-- Small app-wide settings. On the test network: the id of the fork the stored trades belong to (see src/fork.ts).
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
