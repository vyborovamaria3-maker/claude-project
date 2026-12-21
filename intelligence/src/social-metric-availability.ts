import type { PgTransaction } from "./entity-registry.js";

export type SocialMetricAvailabilityRow = Readonly<{
  day: string;
  sourceSystem: "tg" | "x";
  metric: "copypasta_ratio" | "scam_ratio" | "bot_ratio";
  scope: "channel_day" | "author_window" | "author_lifetime";
  availability: "available" | "partial" | "unknown" | "no_observation";
  nullReason: "no_observation" | "producer_not_verified" | "partial_coverage" |
    "unknown_coverage" | "zero_eligible_evidence" | null;
  observations: number;
  completeObservations: number;
  partialObservations: number;
  unknownObservations: number;
  zeroDenominatorObservations: number;
  evidenceCount: number;
  denominatorCount: number;
  latestObservedAt: string | null;
}>;

function utcDay(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      new Date(value + "T00:00:00.000Z").toISOString().slice(0, 10) !== value) {
    throw new TypeError("Invalid " + field);
  }
  return value;
}

/**
 * Privacy-safe producer coverage report. It deliberately reports aggregate
 * counts only: no subject refs, handles, message IDs, text, or evidence refs.
 * Rows are known only when both observation and durable ingestion predate asOf.
 */
export async function getSocialMetricAvailability(
  tx: PgTransaction,
  request: Readonly<{ fromDay: string; toDay: string; asOf: string }>,
): Promise<SocialMetricAvailabilityRow[]> {
  const fromDay = utcDay(request.fromDay, "fromDay");
  const toDay = utcDay(request.toDay, "toDay");
  if (fromDay > toDay || Date.parse(toDay + "T00:00:00.000Z") -
      Date.parse(fromDay + "T00:00:00.000Z") > 90 * 86_400_000) {
    throw new TypeError("Invalid social metric availability date range");
  }
  if (typeof request.asOf !== "string" || !Number.isFinite(Date.parse(request.asOf))) {
    throw new TypeError("Invalid asOf");
  }
  const asOf = new Date(request.asOf).toISOString();
  const result = await tx.query(`
    WITH expected(source_system,metric,scope,producer_status) AS (
      VALUES
        ('tg','copypasta_ratio','channel_day','verified'),
        ('tg','bot_ratio','author_lifetime','unverified'),
        ('x','scam_ratio','author_window','unverified'),
        ('x','bot_ratio','author_window','unverified')
    ),
    days AS (
      SELECT d::date AS day
      FROM generate_series($1::date,$2::date,INTERVAL '1 day') d
    ),
    aggregates AS (
      SELECT source_system,metric,scope,
        CASE WHEN scope='author_lifetime' THEN (observed_at AT TIME ZONE 'UTC')::date
          ELSE (window_start AT TIME ZONE 'UTC')::date END AS day,
        COUNT(*)::bigint AS observations,
        COUNT(*) FILTER (WHERE coverage_status='complete')::bigint AS complete_observations,
        COUNT(*) FILTER (WHERE coverage_status='partial')::bigint AS partial_observations,
        COUNT(*) FILTER (WHERE coverage_status='unknown')::bigint AS unknown_observations,
        COUNT(*) FILTER (WHERE denominator=0)::bigint AS zero_denominator_observations,
        COALESCE(SUM(evidence_count),0)::bigint AS evidence_count,
        COALESCE(SUM(denominator),0)::bigint AS denominator_count,
        MAX(observed_at) AS latest_observed_at
      FROM social_metric_observations
      WHERE COALESCE(window_start,observed_at) >= ($1::date::timestamp AT TIME ZONE 'UTC')
        AND COALESCE(window_start,observed_at) < (($2::date + 1)::timestamp AT TIME ZONE 'UTC')
        AND observed_at <= $3::timestamptz AND created_at <= $3::timestamptz
      GROUP BY source_system,metric,scope,
        CASE WHEN scope='author_lifetime' THEN (observed_at AT TIME ZONE 'UTC')::date
          ELSE (window_start AT TIME ZONE 'UTC')::date END
    )
    SELECT to_char(days.day, 'YYYY-MM-DD') AS day, expected.source_system,expected.metric,expected.scope,
      expected.producer_status,
      COALESCE(aggregates.observations,0)::bigint AS observations,
      COALESCE(aggregates.complete_observations,0)::bigint AS complete_observations,
      COALESCE(aggregates.partial_observations,0)::bigint AS partial_observations,
      COALESCE(aggregates.unknown_observations,0)::bigint AS unknown_observations,
      COALESCE(aggregates.zero_denominator_observations,0)::bigint AS zero_denominator_observations,
      COALESCE(aggregates.evidence_count,0)::bigint AS evidence_count,
      COALESCE(aggregates.denominator_count,0)::bigint AS denominator_count,
      aggregates.latest_observed_at
    FROM days CROSS JOIN expected
    LEFT JOIN aggregates ON aggregates.day=days.day
      AND aggregates.source_system=expected.source_system
      AND aggregates.metric=expected.metric AND aggregates.scope=expected.scope
    ORDER BY days.day,expected.source_system,expected.metric
  `, [fromDay,toDay,asOf]);
  return result.rows.map((row) => {
    const n = (value: unknown) => Number(value ?? 0);
    const observations=n(row.observations), complete=n(row.complete_observations);
    const partial=n(row.partial_observations), unknown=n(row.unknown_observations);
    const zero=n(row.zero_denominator_observations);
    let availability: SocialMetricAvailabilityRow["availability"] = "no_observation";
    let nullReason: SocialMetricAvailabilityRow["nullReason"] = null;
    if (observations===0) {
      nullReason=row.producer_status==="unverified" ? "producer_not_verified" : "no_observation";
    } else if (complete===observations && zero===observations) {
      availability="available";
      nullReason="zero_eligible_evidence";
    } else if (complete===observations) {
      availability="available";
    } else if (partial>0) {
      availability="partial";
      nullReason="partial_coverage";
    } else {
      availability="unknown";
      nullReason="unknown_coverage";
    }
    const latest=row.latest_observed_at===null?null:
      new Date(row.latest_observed_at instanceof Date ? row.latest_observed_at : String(row.latest_observed_at)).toISOString();
    return {
      day:String(row.day).slice(0,10),
      sourceSystem:row.source_system as "tg"|"x",
      metric:row.metric as "copypasta_ratio"|"scam_ratio"|"bot_ratio",
      scope:row.scope as "channel_day"|"author_window"|"author_lifetime",
      availability,nullReason,observations,completeObservations:complete,
      partialObservations:partial,unknownObservations:unknown,
      zeroDenominatorObservations:zero,evidenceCount:n(row.evidence_count),
      denominatorCount:n(row.denominator_count),latestObservedAt:latest,
    };
  });
}
