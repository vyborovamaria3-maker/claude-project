import type { PoolClient } from "pg";
import { xIntelligenceOutboxEnabled } from "./intelligence-outbox";

export type XAuthorScamMetricOptions = Readonly<{
  windowDays?: number;
  asOf?: Date;
  threshold?: number;
  minSample?: number;
}>;

/**
 * Publish X scam ratios at author/day scope from the existing heuristic
 * tweet_toxicity producer. The ratio is the share of scored posts over a
 * configurable scam_score threshold; it is not a model probability or bot
 * classifier. Coverage remains unknown because collected posts are partial.
 *
 * Caller owns the transaction. Payloads contain only stable author IDs,
 * counts, timestamps and opaque provenance references—never handles or text.
 */
export async function emitXAuthorScamRatioObservations(
  client: PoolClient,
  options: XAuthorScamMetricOptions = {},
): Promise<number> {
  if (!xIntelligenceOutboxEnabled() ||
      process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED !== "true") return 0;
  const windowDays=options.windowDays??30;
  const threshold=options.threshold??0.7;
  const minSample=options.minSample??10;
  const asOf=options.asOf??new Date();
  if(!Number.isSafeInteger(windowDays)||windowDays<1||windowDays>90)
    throw new TypeError("windowDays must be an integer from 1 to 90");
  if(!Number.isFinite(threshold)||threshold<0||threshold>1)
    throw new TypeError("Invalid scam threshold");
  if(!Number.isSafeInteger(minSample)||minSample<1||minSample>1000)
    throw new TypeError("minSample must be an integer from 1 to 1000");
  if(!(asOf instanceof Date)||!Number.isFinite(asOf.getTime()))
    throw new TypeError("Invalid X author metric asOf");

  const result=await client.query(
    `WITH grouped AS (
       SELECT t.author_id,
         (to_timestamp(t.posted_at/1000.0) AT TIME ZONE 'UTC')::date AS metric_day,
         tox.score_model,
         count(*)::bigint AS denominator,
         count(*) FILTER (WHERE tox.scam_score >= $4)::bigint AS numerator,
         max(tox.scored_at)::bigint AS max_scored_at
       FROM twitter_tweets t
       JOIN tweet_toxicity tox ON tox.tweet_id=t.tweet_id
       WHERE t.author_id ~ '^[1-9][0-9]{0,24}         AND t.posted_at IS NOT NULL AND tox.scored_at IS NOT NULL
         AND t.posted_at >= $1::bigint
         AND t.posted_at < $2::bigint
         AND tox.scored_at <= $3::bigint
         AND length(tox.score_model) BETWEEN 1 AND 64
       GROUP BY t.author_id,(to_timestamp(t.posted_at/1000.0) AT TIME ZONE 'UTC')::date,tox.score_model
       HAVING count(*) >= $5
     ), observations AS (
       SELECT g.*,
         (g.metric_day::timestamp AT TIME ZONE 'UTC') AS window_start,
         ((g.metric_day+1)::timestamp AT TIME ZONE 'UTC') AS window_end,
         'x:author:' || g.author_id || ':scam:' || to_char(g.metric_day,'YYYY-MM-DD') ||
           ':r' || md5(g.author_id || '|' || g.metric_day::text || '|' || g.score_model ||
             '|' || g.numerator::text || '|' || g.denominator::text || '|' ||
             g.max_scored_at::text || '|' || $4::text) AS observation_id,
         GREATEST(clock_timestamp(),to_timestamp(g.max_scored_at/1000.0)) AS observed_at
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
         'value',o.numerator::numeric/NULLIF(o.denominator,0),
         'modelId',NULL,
         'modelVersion',o.score_model || ':scam-score-threshold-' || $4::text,
         'observedAt',o.observed_at,
         'computedAt',to_timestamp(o.max_scored_at/1000.0),
         'coverageStatus','unknown','evidenceCount',o.denominator,
         'supersedesObservationId',prior.observation_id,
         'evidenceRef','x:author-scam:' || o.author_id || ':' ||
           to_char(o.metric_day,'YYYY-MM-DD') || ':' || o.score_model || ':threshold:' || $4::text
       )),o.observed_at
     FROM observations o
     LEFT JOIN LATERAL (
       SELECT e.payload #>> '{observation,observationId}' AS observation_id
       FROM outbox_events e
       WHERE e.source_system='x' AND e.event_kind='social_metric_observed'
         AND e.payload #>> '{observation,subjectRef}'='x:author:' || o.author_id
         AND e.payload #>> '{observation,metric}'='scam_ratio'
         AND e.payload #>> '{observation,scope}'='author_window'
         AND (e.payload #>> '{observation,windowStart}')::timestamptz=o.window_start
         AND e.payload #>> '{observation,modelVersion}'=
           o.score_model || ':scam-score-threshold-' || $4::text
       ORDER BY e.created_at DESC,e.id DESC LIMIT 1
     ) prior ON TRUE
     ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`,
    [windowStartMs,windowEndMs,asOf.getTime(),threshold,minSample],
  );
  return result.rowCount??0;
}

         AND t.posted_at IS NOT NULL AND tox.scored_at IS NOT NULL
         AND t.posted_at >= $1::bigint
         AND t.posted_at < $2::bigint
         AND tox.scored_at <= $3::bigint
         AND length(tox.score_model) BETWEEN 1 AND 64
       GROUP BY t.author_id,(to_timestamp(t.posted_at/1000.0) AT TIME ZONE 'UTC')::date,tox.score_model
       HAVING count(*) >= $4
     ), observations AS (
       SELECT g.*,
         (g.metric_day::timestamp AT TIME ZONE 'UTC') AS window_start,
         ((g.metric_day+1)::timestamp AT TIME ZONE 'UTC') AS window_end,
         'x:author:' || g.author_id || ':scam:' || to_char(g.metric_day,'YYYY-MM-DD') ||
           ':r' || md5(g.author_id || '|' || g.metric_day::text || '|' || g.score_model ||
             '|' || g.numerator::text || '|' || g.denominator::text || '|' ||
             g.max_scored_at::text || '|' || $4::text) AS observation_id,
         GREATEST(clock_timestamp(),to_timestamp(g.max_scored_at/1000.0)) AS observed_at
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
         'value',o.numerator::numeric/NULLIF(o.denominator,0),
         'modelId',NULL,
         'modelVersion',o.score_model || ':scam-score-threshold-' || $4::text,
         'observedAt',o.observed_at,
         'computedAt',to_timestamp(o.max_scored_at/1000.0),
         'coverageStatus','unknown','evidenceCount',o.denominator,
         'supersedesObservationId',prior.observation_id,
         'evidenceRef','x:author-scam:' || o.author_id || ':' ||
           to_char(o.metric_day,'YYYY-MM-DD') || ':' || o.score_model || ':threshold:' || $4::text
       )),o.observed_at
     FROM observations o
     LEFT JOIN LATERAL (
       SELECT e.payload #>> '{observation,observationId}' AS observation_id
       FROM outbox_events e
       WHERE e.source_system='x' AND e.event_kind='social_metric_observed'
         AND e.payload #>> '{observation,subjectRef}'='x:author:' || o.author_id
         AND e.payload #>> '{observation,metric}'='scam_ratio'
         AND e.payload #>> '{observation,scope}'='author_window'
         AND (e.payload #>> '{observation,windowStart}')::timestamptz=o.window_start
         AND e.payload #>> '{observation,modelVersion}'=
           o.score_model || ':scam-score-threshold-' || $4::text
       ORDER BY e.created_at DESC,e.id DESC LIMIT 1
     ) prior ON TRUE
     ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`,
    [windowStartMs,windowEndMs,asOf.getTime(),threshold,minSample],
  );
  return result.rowCount??0;
}

         AND t.posted_at IS NOT NULL AND tox.scored_at IS NOT NULL
         AND t.posted_at >= $1::bigint
         AND t.posted_at < $2::bigint
         AND tox.scored_at <= $3::bigint
         AND length(tox.score_model) BETWEEN 1 AND 64
       GROUP BY t.author_id,(to_timestamp(t.posted_at/1000.0) AT TIME ZONE 'UTC')::date,tox.score_model
       HAVING count(*) >= $5
     ), observations AS (
       SELECT g.*,
         (g.metric_day::timestamp AT TIME ZONE 'UTC') AS window_start,
         ((g.metric_day+1)::timestamp AT TIME ZONE 'UTC') AS window_end,
         'x:author:' || g.author_id || ':scam:' || to_char(g.metric_day,'YYYY-MM-DD') ||
           ':r' || md5(g.author_id || '|' || g.metric_day::text || '|' || g.score_model ||
             '|' || g.numerator::text || '|' || g.denominator::text || '|' ||
             g.max_scored_at::text || '|' || $4::text) AS observation_id,
         GREATEST(clock_timestamp(),to_timestamp(g.max_scored_at/1000.0)) AS observed_at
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
         'value',o.numerator::numeric/NULLIF(o.denominator,0),
         'modelId',NULL,
         'modelVersion',o.score_model || ':scam-score-threshold-' || $4::text,
         'observedAt',o.observed_at,
         'computedAt',to_timestamp(o.max_scored_at/1000.0),
         'coverageStatus','unknown','evidenceCount',o.denominator,
         'supersedesObservationId',prior.observation_id,
         'evidenceRef','x:author-scam:' || o.author_id || ':' ||
           to_char(o.metric_day,'YYYY-MM-DD') || ':' || o.score_model || ':threshold:' || $4::text
       )),o.observed_at
     FROM observations o
     LEFT JOIN LATERAL (
       SELECT e.payload #>> '{observation,observationId}' AS observation_id
       FROM outbox_events e
       WHERE e.source_system='x' AND e.event_kind='social_metric_observed'
         AND e.payload #>> '{observation,subjectRef}'='x:author:' || o.author_id
         AND e.payload #>> '{observation,metric}'='scam_ratio'
         AND e.payload #>> '{observation,scope}'='author_window'
         AND (e.payload #>> '{observation,windowStart}')::timestamptz=o.window_start
         AND e.payload #>> '{observation,modelVersion}'=
           o.score_model || ':scam-score-threshold-' || $4::text
       ORDER BY e.created_at DESC,e.id DESC LIMIT 1
     ) prior ON TRUE
     ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`,
    [windowStartMs,windowEndMs,asOf.getTime(),threshold,minSample],
  );
  return result.rowCount??0;
}

         AND t.posted_at IS NOT NULL AND tox.scored_at IS NOT NULL
         AND t.posted_at >= $1::bigint
         AND t.posted_at < $2::bigint
         AND tox.scored_at <= $3::bigint
         AND length(tox.score_model) BETWEEN 1 AND 64
       GROUP BY t.author_id,(to_timestamp(t.posted_at/1000.0) AT TIME ZONE 'UTC')::date,tox.score_model
       HAVING count(*) >= $4
     ), observations AS (
       SELECT g.*,
         (g.metric_day::timestamp AT TIME ZONE 'UTC') AS window_start,
         ((g.metric_day+1)::timestamp AT TIME ZONE 'UTC') AS window_end,
         'x:author:' || g.author_id || ':scam:' || to_char(g.metric_day,'YYYY-MM-DD') ||
           ':r' || md5(g.author_id || '|' || g.metric_day::text || '|' || g.score_model ||
             '|' || g.numerator::text || '|' || g.denominator::text || '|' ||
             g.max_scored_at::text || '|' || $4::text) AS observation_id,
         GREATEST(clock_timestamp(),to_timestamp(g.max_scored_at/1000.0)) AS observed_at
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
         'value',o.numerator::numeric/NULLIF(o.denominator,0),
         'modelId',NULL,
         'modelVersion',o.score_model || ':scam-score-threshold-' || $4::text,
         'observedAt',o.observed_at,
         'computedAt',to_timestamp(o.max_scored_at/1000.0),
         'coverageStatus','unknown','evidenceCount',o.denominator,
         'supersedesObservationId',prior.observation_id,
         'evidenceRef','x:author-scam:' || o.author_id || ':' ||
           to_char(o.metric_day,'YYYY-MM-DD') || ':' || o.score_model || ':threshold:' || $4::text
       )),o.observed_at
     FROM observations o
     LEFT JOIN LATERAL (
       SELECT e.payload #>> '{observation,observationId}' AS observation_id
       FROM outbox_events e
       WHERE e.source_system='x' AND e.event_kind='social_metric_observed'
         AND e.payload #>> '{observation,subjectRef}'='x:author:' || o.author_id
         AND e.payload #>> '{observation,metric}'='scam_ratio'
         AND e.payload #>> '{observation,scope}'='author_window'
         AND (e.payload #>> '{observation,windowStart}')::timestamptz=o.window_start
         AND e.payload #>> '{observation,modelVersion}'=
           o.score_model || ':scam-score-threshold-' || $4::text
       ORDER BY e.created_at DESC,e.id DESC LIMIT 1
     ) prior ON TRUE
     ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`,
    [windowStartMs,windowEndMs,asOf.getTime(),threshold,minSample],
  );
  return result.rowCount??0;
}
