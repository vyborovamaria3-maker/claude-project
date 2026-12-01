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
    CHECK (last_status IN ('idle','running','succeeded','partial','paused_budget','failed')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0
    CHECK (consecutive_failures >= 0),
  last_error_code TEXT,
  last_result JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(last_result) = 'object'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS intelligence_producer_state_status_idx
  ON intelligence_producer_state(last_status, updated_at);

-- Shared UTC-day RPC guard. Reservations count against the budget before a
-- child process starts; interrupted runs conservatively consume the full
-- reservation so a crash cannot silently exceed the configured daily limit.
CREATE TABLE IF NOT EXISTS intelligence_producer_rpc_budget (
  usage_day DATE PRIMARY KEY,
  committed_requests INTEGER NOT NULL DEFAULT 0
    CHECK (committed_requests >= 0),
  reserved_requests INTEGER NOT NULL DEFAULT 0
    CHECK (reserved_requests >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
