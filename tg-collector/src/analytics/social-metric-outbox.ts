import type { PoolClient } from "pg";
import { ANALYSIS_VERSION } from "./extract.js";
import { telegramOutboxEnabled } from "../persistence/outbox.js";

type Observation = Readonly<{
  schemaVersion: "social-metric-v1";
  observationId: string;
  sourceSystem: "tg";
  metric: "copypasta_ratio";
  scope: "channel_day";
  subjectRef: string;
  windowStart: string;
  windowEnd: string;
  valueKind: "ratio";
  numerator: number;
  denominator: number;
  value: number | null;
  modelId: null;
  modelVersion: string;
  observedAt: string;
  computedAt: string;
  coverageStatus: "unknown";
  evidenceCount: number;
  supersedesObservationId: string | null;
  evidenceRef: string;
}>;

function isoTimestamp(value: Date | string): string {\n  const date = value instanceof Date ? value : new Date(value);\n  if (!Number.isFinite(date.getTime())) throw new TypeError("Invalid metric timestamp");\n  return date.toISOString();\n}\n\nfunction utcDayWindow(day: string): { start: string; end: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new TypeError("Invalid UTC metric day");
  const start = new Date(day + "T00:00:00.000Z");
  if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0, 10) !== day) {
    throw new TypeError("Invalid UTC metric day");
  }
  return { start: start.toISOString(), end: new Date(start.getTime() + 86_400_000).toISOString() };
}

/**
 * Emit one privacy-safe channel/day copy-ratio observation after the source
 * aggregate has been refreshed. The observation is deliberately marked
 * unknown coverage: a collected day is not proof of complete channel history.
 */
export async function emitTgChannelCopyRatioObservations(
  tx: PoolClient,
  sourceId: string,
  days: string[],
): Promise<number> {
  if (!telegramOutboxEnabled()) return 0;
  const source = await tx.query<{ peer_id: string | null }>(
    "SELECT peer_id FROM tg_sources WHERE id=$1 FOR KEY SHARE", [sourceId],
  );
  const peerId = source.rows[0]?.peer_id;
  if (typeof peerId !== "string" || !/^-?[1-9][0-9]{0,19}$/.test(peerId)) {
    throw new Error("TG_INTELLIGENCE_PEER_UNRESOLVED: stable numeric channel peer_id required");
  }
  const uniqueDays = [...new Set(days)];
  let emitted = 0;
  for (const day of uniqueDays) {
    const window = utcDayWindow(day);
    const metrics = await tx.query<{
      clustered_messages: string;
      unique_copy_clusters: string;
      computed_at: Date | string | null;
      observed_at: Date | string;
    }>(
      `SELECT
         count(*) FILTER (WHERE fp.cluster_id IS NOT NULL)::text AS clustered_messages,
         count(DISTINCT fp.cluster_id)::text AS unique_copy_clusters,
         (SELECT computed_at FROM tg_channel_metrics_daily
          WHERE source_id=$1 AND day=$2::date AND analysis_version=$3) AS computed_at,
         clock_timestamp() AS observed_at
       FROM tg_message_fingerprints fp
       JOIN tg_messages m USING(source_id,message_id)
       WHERE fp.source_id=$1 AND fp.analysis_version=$3
         AND fp.cluster_id IS NOT NULL AND m.deleted_at IS NULL
         AND (m.posted_at AT TIME ZONE 'UTC')::date=$2::date`,
      [sourceId, day, ANALYSIS_VERSION],
    );
    const row = metrics.rows[0];
    if (!row || row.computed_at === null) continue;
    const denominator = Number(row.clustered_messages);
    const uniqueClusters = Number(row.unique_copy_clusters);
    if (!Number.isSafeInteger(denominator) || denominator < 0 ||
        !Number.isSafeInteger(uniqueClusters) || uniqueClusters < 0 ||
        uniqueClusters > denominator) {
      throw new TypeError("Invalid Telegram channel copy metric counts");
    }
    const numerator = denominator - uniqueClusters;
    const observedAt = new Date(row.observed_at).toISOString();
    const computedAt = new Date(row.computed_at).toISOString();
    const observationId = `tg:channel:${peerId}:copypasta:${day}:v${ANALYSIS_VERSION}:${new Date(observedAt).getTime()}`;
    const subjectRef = `tg:source:${peerId}`;
    const evidenceRef = `tg:channel-metric:${peerId}:${day}:copy-v${ANALYSIS_VERSION}`;
    const prior = await tx.query<{ observation_id: string }>(
      `SELECT payload #>> '{observation,observationId}' AS observation_id
       FROM outbox_events
       WHERE source_system='tg' AND event_kind='social_metric_observed'
         AND payload #>> '{observation,subjectRef}'=$1
         AND payload #>> '{observation,metric}'='copypasta_ratio'
         AND payload #>> '{observation,windowStart}'=$2
       ORDER BY created_at DESC LIMIT 1`,
      [subjectRef, window.start],
    );
    const observation: Observation = {
      schemaVersion: "social-metric-v1",
      observationId,
      sourceSystem: "tg",
      metric: "copypasta_ratio",
      scope: "channel_day",
      subjectRef,
      windowStart: window.start,
      windowEnd: window.end,
      valueKind: "ratio",
      numerator,
      denominator,
      value: denominator === 0 ? null : numerator / denominator,
      modelId: null,
      modelVersion: `tg-normalized-exact-copy-v${ANALYSIS_VERSION}`,
      observedAt,
      computedAt,
      coverageStatus: "unknown",
      evidenceCount: denominator,
      supersedesObservationId: prior.rows[0]?.observation_id ?? null,
      evidenceRef,
    };
    const eventKey = observationId;
    await tx.query(
      `INSERT INTO outbox_events
        (source_system,event_kind,event_key,schema_version,payload,created_at)
       VALUES ('tg','social_metric_observed',$1,'social-metric-v1',$2::jsonb,clock_timestamp())
       ON CONFLICT (source_system,event_kind,event_key) DO NOTHING`,
      [eventKey, JSON.stringify({ observation })],
    );
    emitted++;
  }
  return emitted;
}
