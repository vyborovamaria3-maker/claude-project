import type { PoolClient } from "pg";
import { ANALYSIS_VERSION } from "./extract.js";
import { emitTgAuthorBotScoreOutbox } from "../persistence/outbox.js";

export const TG_AUTHOR_BOT_SCORE_VERSION = "automation-anomaly-heuristic-v1";

export type TelegramAuthorBehaviorFeatures = Readonly<{
  messageCount: number;
  activeDays: number;
  sourceCount: number;
  crossAuthorCopyRatio: number;
  rapidBurstRatio: number;
  interMessageGapCv: number | null;
  intervalCount: number;
}>;

/**
 * An uncalibrated behavioral-anomaly index, NOT a probability that a person
 * is a bot. It is emitted only as shadow author_lifetime evidence and must
 * never be used to infer identity or automatically penalize an account.
 */
export function scoreTelegramAuthorBehavior(
  features: TelegramAuthorBehaviorFeatures,
): number | null {
  const counts = [features.messageCount, features.activeDays, features.sourceCount, features.intervalCount];
  if (counts.some((value) => !Number.isSafeInteger(value) || value < 0) ||
      features.messageCount < 30 || features.activeDays < 3 || features.intervalCount < 20) {
    return null;
  }
  for (const value of [features.crossAuthorCopyRatio, features.rapidBurstRatio]) {
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new TypeError("Invalid author behavior ratio");
  }
  const cv = features.interMessageGapCv;
  if (cv !== null && (!Number.isFinite(cv) || cv < 0)) throw new TypeError("Invalid inter-message gap CV");

  // Low inter-message variance is a weak signal only; it receives a small
  // weight because scheduled human publishers can be highly regular too.
  const regularity = cv === null ? 0 : Math.max(0, Math.min(1, 1 - cv));
  const score = 0.55 * features.crossAuthorCopyRatio +
    0.30 * features.rapidBurstRatio + 0.15 * regularity;
  return Math.round(Math.max(0, Math.min(1, score)) * 10_000) / 10_000;
}

type FeatureRow = {
  author_id: string;
  message_count: string;
  active_days: string;
  source_count: string;
  cross_author_copy_ratio: string;
  rapid_burst_ratio: string;
  inter_message_gap_cv: string | null;
  interval_count: string;
  computed_at: Date | string;
};

/**
 * Explicit offline refresh. Uses stable numeric Telegram author IDs and
 * excludes deleted messages. The 30-day observation window is bounded.
 * Coverage remains unknown because collected channel history is not proof
 * of complete Telegram history. Outbox emission is separately opt-in.
 */
export async function refreshTelegramAuthorBotScores(
  tx: PoolClient,
  options: { windowDays?: number; asOf?: Date } = {},
): Promise<{ scored: number; skipped: number }> {
  const windowDays = options.windowDays ?? 30;
  if (!Number.isSafeInteger(windowDays) || windowDays < 7 || windowDays > 90) {
    throw new TypeError("windowDays must be an integer from 7 to 90");
  }
  const asOf = options.asOf ?? new Date();
  if (!(asOf instanceof Date) || !Number.isFinite(asOf.getTime())) {
    throw new TypeError("Invalid author score asOf");
  }
  const result = await tx.query<FeatureRow>(
    `WITH eligible AS (
       SELECT m.sender_id,m.source_id,m.message_id,m.posted_at,fp.fingerprint,
         lag(m.posted_at) OVER (
           PARTITION BY m.sender_id ORDER BY m.posted_at,m.source_id,m.message_id
         ) AS previous_posted_at
       FROM tg_messages m
       LEFT JOIN tg_message_fingerprints fp
         ON fp.source_id=m.source_id AND fp.message_id=m.message_id
        AND fp.analysis_version=$3
       WHERE m.deleted_at IS NULL
         AND m.posted_at >= $1::timestamptz - ($2::integer * INTERVAL '1 day')
         AND m.posted_at <= $1::timestamptz
         AND m.sender_id ~ '^[1-9][0-9]{0,24}$'
     ), fingerprint_authors AS (
       SELECT fingerprint,count(DISTINCT sender_id)::integer AS author_count
       FROM eligible WHERE fingerprint IS NOT NULL
       GROUP BY fingerprint
     ), author_features AS (
       SELECT e.sender_id,
         count(*)::integer AS message_count,
         count(DISTINCT (e.posted_at AT TIME ZONE 'UTC')::date)::integer AS active_days,
         count(DISTINCT e.source_id)::integer AS source_count,
         avg(CASE WHEN fa.author_count>1 THEN 1.0 ELSE 0.0 END) AS cross_author_copy_ratio,
         avg(CASE WHEN e.previous_posted_at IS NOT NULL
                   AND extract(epoch FROM (e.posted_at-e.previous_posted_at)) BETWEEN 0 AND 60
                  THEN 1.0 ELSE 0.0 END) AS rapid_burst_ratio,
         stddev_pop(extract(epoch FROM (e.posted_at-e.previous_posted_at)))
           FILTER (WHERE e.previous_posted_at IS NOT NULL)
           / nullif(avg(extract(epoch FROM (e.posted_at-e.previous_posted_at)))
             FILTER (WHERE e.previous_posted_at IS NOT NULL),0) AS inter_message_gap_cv,
         count(e.previous_posted_at)::integer AS interval_count
       FROM eligible e
       LEFT JOIN fingerprint_authors fa ON fa.fingerprint=e.fingerprint
       GROUP BY e.sender_id
       HAVING count(*) >= 30
          AND count(DISTINCT (e.posted_at AT TIME ZONE 'UTC')::date) >= 3
          AND count(e.previous_posted_at) >= 20
     )
     SELECT f.*,clock_timestamp() AS computed_at
     FROM author_features f
     ORDER BY f.sender_id
     LIMIT 10000`,
    [asOf.toISOString(), windowDays, ANALYSIS_VERSION],
  );

  let scored = 0;
  let skipped = 0;
  for (const row of result.rows) {
    const features: TelegramAuthorBehaviorFeatures = {
      messageCount: Number(row.message_count),
      activeDays: Number(row.active_days),
      sourceCount: Number(row.source_count),
      crossAuthorCopyRatio: Number(row.cross_author_copy_ratio),
      rapidBurstRatio: Number(row.rapid_burst_ratio),
      interMessageGapCv: row.inter_message_gap_cv === null ? null : Number(row.inter_message_gap_cv),
      intervalCount: Number(row.interval_count),
    };
    const score = scoreTelegramAuthorBehavior(features);
    if (score === null) {
      skipped++;
      continue;
    }
    const computedAt = new Date(row.computed_at);
    if (!Number.isFinite(computedAt.getTime()) || computedAt > asOf) {
      throw new Error("Author score computation clock exceeds requested asOf");
    }
    const modelVersion = TG_AUTHOR_BOT_SCORE_VERSION;
    await tx.query(
      `INSERT INTO tg_author_bot_scores
        (author_id,bot_score,features,model_version,computed_at,evidence_count)
       VALUES($1,$2,$3::jsonb,$4,$5,$6)`,
      [row.author_id,score,JSON.stringify({
        scoreKind:"uncalibrated_behavioral_anomaly_index",
        windowDays,asOf:asOf.toISOString(),...features,
      }),modelVersion,computedAt,features.messageCount],
    );
    await emitTgAuthorBotScoreOutbox(tx,{
      authorId:row.author_id,botScore:score,modelVersion,
      computedAt,evidenceCount:features.messageCount,
    });
    scored++;
  }
  return {scored,skipped};
}
