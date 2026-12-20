import type { PoolClient } from "pg";
import { xIntelligenceOutboxEnabled } from "./intelligence-outbox";

/**
 * Publish X scam ratios at author/day scope from the existing heuristic
 * tweet_toxicity producer. The ratio is the share of scored posts with
 * scam_score >= 0.5; it is not a model probability or a token-level score.
 *
 * Caller owns the transaction. Payloads contain only stable author IDs,
 * counts, timestamps and opaque provenance references—never handles or text.
 */
export async function emitXAuthorScamRatioObservations(client: PoolClient): Promise<number> {
  if (!xIntelligenceOutboxEnabled()) return 0;
  const result = await client.query(`WITH grouped AS (
    SELECT t.author_id,
      (to_timestamp(t.posted_at / 1000.0) AT TIME ZONE 'UTC')::date AS metric_day,
      COUNT(*)::bigint AS denominator,
      COUNT(*) FILTER (WHERE tox.scam_score >= 0.5)::bigint AS numerator,
      MAX(tox.scored_at)::bigint AS max_scored_at
    FROM twitter_tweets t
    JOIN tweet_toxicity tox ON tox.tweet_id=t.tweet_id
    WHERE t.author_id ~ '^[1-9][0-9]{0,24}$'
      AND t.posted_at IS NOT NULL AND tox.scored_at IS NOT NULL
    GROUP BY t.author_id,(to_timestamp(t.posted_at / 1000.0) AT TIME ZONE 'UTC')::date
  ), observations AS (
    SELECT g.*,
      date_trunc('day',g.metric_day::timestamp AT TIME ZONE 'UTC') AS window_start,
      date_trunc('day',g.metric_day::timestamp AT TIME ZONE 'UTC') + INTERVAL '1 day' AS window_end,
      'x:author:' || g.author_id || ':scam:' || to_char(g.metric_day,'YYYY-MM-DD') ||
        ':r' || md5(g.author_id || '|' || g.metric_day::text || '|' || g.numerator::text || '|' ||
                   g.denominator::text || '|' || g.max_scored_at::text) AS observation_id,
      GREATEST(clock_timestamp(),to_timestamp(g.max_scored_at / 1000.0)) AS observed_at
    FROM grouped g
  )
  INSERT INTO outbox_events(source_system,event_kind,event_key,schema_version,payload,created_at)
  SELECT 'x','social_metric_observed',o.observation_id,'social-metric-v1',
    jsonb_build_object('observation',jsonb_build_object(
      'schemaVersion','social-metric-v1','observationId',o.observation_id,
      'sourceSystem','x','metric','scam_ratio','scope','author_window',
      'subjectRef','x:author:' || o.author_id,
      'windowStart',o.window_start,'windowEnd',o.window_end,
      'valueKind','ratio','numerator',o.numerator,'denominator',o.denominator,
      'value',o.numerator::numeric / NULLIF(o.denominator,0),
      'modelId',NULL,'modelVersion','heuristic-v1:scam-score-threshold-0.5',
      'observedAt',o.observed_at,
      'computedAt',to_timestamp(o.max_scored_at / 1000.0),
      'coverageStatus','unknown','evidenceCount',o.denominator,
      'supersedesObservationId',prior.observation_id,
      'evidenceRef','x:author-scam:' || o.author_id || ':' || to_char(o.metric_day,'YYYY-MM-DD') || ':heuristic-v1'
    )), o.observed_at
  FROM observations o
  LEFT JOIN LATERAL (
    SELECT e.payload #>> '{observation,observationId}' AS observation_id
    FROM outbox_events e
    WHERE e.source_system='x' AND e.event_kind='social_metric_observed'
      AND e.payload #>> '{observation,subjectRef}'='x:author:' || o.author_id
      AND e.payload #>> '{observation,metric}'='scam_ratio'
      AND e.payload #>> '{observation,scope}'='author_window'
      AND (e.payload #>> '{observation,windowStart}')::timestamptz=o.window_start
    ORDER BY e.created_at DESC,e.id DESC LIMIT 1
  ) prior ON TRUE
  ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`);
  return result.rowCount ?? 0;
}