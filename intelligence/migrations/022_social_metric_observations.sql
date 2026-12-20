-- Typed, scope-preserving social metric observations.
-- Additive only: no source producer is enabled by this migration.
CREATE TABLE IF NOT EXISTS social_metric_observations (
  observation_id TEXT PRIMARY KEY CHECK (length(observation_id) BETWEEN 1 AND 256),
  schema_version TEXT NOT NULL CHECK (schema_version = 'social-metric-v1'),
  source_system TEXT NOT NULL CHECK (source_system IN ('tg','x')),
  metric TEXT NOT NULL CHECK (metric IN ('copypasta_ratio','scam_ratio','bot_ratio')),
  scope TEXT NOT NULL CHECK (scope IN ('channel_day','author_window','author_lifetime','token_day','message')),
  subject_ref TEXT NOT NULL CHECK (length(subject_ref) BETWEEN 1 AND 256),
  window_start TIMESTAMPTZ,
  window_end TIMESTAMPTZ,
  value_kind TEXT NOT NULL CHECK (value_kind IN ('ratio','probability')),
  numerator BIGINT CHECK (numerator IS NULL OR numerator >= 0),
  denominator BIGINT CHECK (denominator IS NULL OR denominator >= 0),
  value NUMERIC CHECK (value IS NULL OR value BETWEEN 0 AND 1),
  model_id TEXT REFERENCES model_registry(model_id),
  model_version TEXT NOT NULL CHECK (length(model_version) BETWEEN 1 AND 128),
  observed_at TIMESTAMPTZ NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL,
  coverage_status TEXT NOT NULL CHECK (coverage_status IN ('complete','partial','unknown')),
  evidence_count BIGINT NOT NULL CHECK (evidence_count >= 0),
  supersedes_observation_id TEXT REFERENCES social_metric_observations(observation_id),
  evidence_ref TEXT NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 512),
  observation_sha256 TEXT NOT NULL CHECK (observation_sha256 ~ '^[0-9a-f]{64}
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (computed_at <= observed_at),
  CHECK (supersedes_observation_id IS NULL OR supersedes_observation_id <> observation_id),
  CHECK ((window_start IS NULL) = (window_end IS NULL)),
  CHECK (window_start IS NULL OR window_start < window_end),
  CHECK (
    (scope = 'message' AND window_start IS NULL AND value_kind = 'probability')
    OR
    (scope = 'author_lifetime' AND window_start IS NULL)
    OR
    (scope <> 'message' AND window_start IS NOT NULL)
  ),
  CHECK (
    (value_kind = 'ratio' AND numerator IS NOT NULL AND denominator IS NOT NULL
      AND numerator <= denominator
      AND ((denominator = 0 AND value IS NULL)
        OR (denominator > 0 AND value IS NOT NULL
          AND abs(value - numerator::numeric / denominator::numeric) <= 0.000000001)))
    OR
    (value_kind = 'probability' AND numerator IS NULL AND denominator IS NULL
      AND value IS NOT NULL AND model_id IS NOT NULL)
  ),
  CHECK (coverage_status <> 'complete' OR window_end IS NULL OR observed_at >= window_end),
  CHECK (metric <> 'copypasta_ratio' OR source_system = 'tg')
);
CREATE INDEX IF NOT EXISTS idx_social_metric_subject_asof
  ON social_metric_observations(source_system,metric,scope,subject_ref,observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_metric_window_asof
  ON social_metric_observations(source_system,metric,scope,window_start,window_end,observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_metric_supersedes
  ON social_metric_observations(supersedes_observation_id)
  WHERE supersedes_observation_id IS NOT NULL;

-- Corrections are new observations linked through supersedes_observation_id.
-- Historical evidence is not silently rewritten or deleted.
CREATE OR REPLACE FUNCTION reject_social_metric_observation_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'social_metric_observations is append-only; insert a superseding observation';
END;
$$;

DROP TRIGGER IF EXISTS social_metric_observations_append_only ON social_metric_observations;
CREATE TRIGGER social_metric_observations_append_only
  BEFORE UPDATE OR DELETE ON social_metric_observations
  FOR EACH ROW EXECUTE FUNCTION reject_social_metric_observation_mutation();
),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (computed_at <= observed_at),
  CHECK ((window_start IS NULL) = (window_end IS NULL)),
  CHECK (window_start IS NULL OR window_start < window_end),
  CHECK (
    (scope = 'message' AND window_start IS NULL AND value_kind = 'probability')
    OR
    (scope = 'author_lifetime' AND window_start IS NULL)
    OR
    (scope <> 'message' AND window_start IS NOT NULL)
  ),
  CHECK (
    (value_kind = 'ratio' AND numerator IS NOT NULL AND denominator IS NOT NULL
      AND numerator <= denominator
      AND ((denominator = 0 AND value IS NULL)
        OR (denominator > 0 AND value IS NOT NULL
          AND abs(value - numerator::numeric / denominator::numeric) <= 0.000000001)))
    OR
    (value_kind = 'probability' AND numerator IS NULL AND denominator IS NULL
      AND value IS NOT NULL AND model_id IS NOT NULL)
  ),
  CHECK (coverage_status <> 'complete' OR window_end IS NULL OR observed_at >= window_end),
  CHECK (metric <> 'copypasta_ratio' OR source_system = 'tg')
);
CREATE INDEX IF NOT EXISTS idx_social_metric_subject_asof
  ON social_metric_observations(source_system,metric,scope,subject_ref,observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_metric_window_asof
  ON social_metric_observations(source_system,metric,scope,window_start,window_end,observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_metric_supersedes
  ON social_metric_observations(supersedes_observation_id)
  WHERE supersedes_observation_id IS NOT NULL;

-- Corrections are new observations linked through supersedes_observation_id.
-- Historical evidence is not silently rewritten or deleted.
CREATE OR REPLACE FUNCTION reject_social_metric_observation_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'social_metric_observations is append-only; insert a superseding observation';
END;
$$;

DROP TRIGGER IF EXISTS social_metric_observations_append_only ON social_metric_observations;
CREATE TRIGGER social_metric_observations_append_only
  BEFORE UPDATE OR DELETE ON social_metric_observations
  FOR EACH ROW EXECUTE FUNCTION reject_social_metric_observation_mutation();


-- A correction may only supersede an earlier observation of the same metric,
-- source, scope, and subject. It must become known strictly later.
CREATE OR REPLACE FUNCTION validate_social_metric_supersession()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prior social_metric_observations%ROWTYPE;
BEGIN
  IF NEW.supersedes_observation_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO prior
  FROM social_metric_observations
  WHERE observation_id = NEW.supersedes_observation_id
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'superseded social metric observation does not exist';
  END IF;
  IF prior.source_system <> NEW.source_system
     OR prior.metric <> NEW.metric
     OR prior.scope <> NEW.scope
     OR prior.subject_ref <> NEW.subject_ref THEN
    RAISE EXCEPTION 'social metric correction must preserve source, metric, scope, and subject';
  END IF;
  IF NEW.observed_at <= prior.observed_at THEN
    RAISE EXCEPTION 'social metric correction must have a later observed_at';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS social_metric_observations_validate_supersession ON social_metric_observations;
CREATE TRIGGER social_metric_observations_validate_supersession
  BEFORE INSERT ON social_metric_observations
  FOR EACH ROW EXECUTE FUNCTION validate_social_metric_supersession();
