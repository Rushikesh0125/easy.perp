-- Detect closes the keeper refused (price moved past the limit) and let the user retry with a wider limit.
ALTER TABLE positions ADD COLUMN close_request_pda TEXT;
ALTER TABLE positions ADD COLUMN close_submitted_at INTEGER;
ALTER TABLE positions ADD COLUMN close_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE positions ADD COLUMN close_error TEXT;
