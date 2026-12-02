-- Per-IP hourly count of uncached AI explanation calls (cost guard).
CREATE TABLE ai_calls (
  ip TEXT NOT NULL,
  hour INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, hour)
);
