-- Durable, non-secret state for opt-in local source producer scheduling.
-- Cursor advances only after a bounded producer run has completed successfully
-- or reported a resumable partial result. Existing source events remain in
-- their native transactional outboxes.
CREATE TABLE IF NOT EXISTS intelligence_producer_state (
  producer_name TEXT PRIMARY KEY
    CHECK (producer_name IN ('x-mint-verifier','tg-token-resolver')),
  cursor TEXT NOT NULL DEFAULT '0'
    CHECK (cursor ~ '^(0|[1-9][0-9]{0,24})$'),
  last_started_at TIMESTAMPTZ,
  last_completed_at TIMESTAMPTZ,
  last_status TEXT NOT NULL DEFAULT 'idle'
    CHECK (last_status IN ('idle','running','succeeded','partial','failed')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0
    CHECK (consecutive_failures >= 0),
  last_error_code TEXT,
  last_result JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(last_result) = 'object'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS intelligence_producer_state_status_idx
  ON intelligence_producer_state(last_status, updated_at);
