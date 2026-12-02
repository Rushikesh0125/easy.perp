-- Crowd: authors can delete their ideas; anyone signed in can report one (hidden for them at once, for everyone
-- after IDEA_REPORT_HIDE reports). When a user last changed their handle (rate limit).
ALTER TABLE ideas ADD COLUMN deleted_at INTEGER;
ALTER TABLE users ADD COLUMN handle_set_at INTEGER;
CREATE TABLE IF NOT EXISTS idea_reports (
  idea_id TEXT NOT NULL REFERENCES ideas(id),
  user_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('spam', 'abuse', 'misleading', 'other')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (idea_id, user_id)
);
