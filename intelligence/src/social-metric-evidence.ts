import { createHash } from "node:crypto";
import type { PgTransaction } from "./entity-registry.js";

export type SocialMetricSource = "tg" | "x";
export type SocialMetricName = "copypasta_ratio" | "scam_ratio" | "bot_ratio";
export type SocialMetricScope = "channel_day" | "author_window" | "author_lifetime" | "token_day" | "message";
export type SocialMetricValueKind = "ratio" | "probability";
export type SocialMetricCoverage = "complete" | "partial" | "unknown";

/**
 * Privacy-safe, immutable evidence for one scoped social metric observation.
 * This type deliberately does not accept message text, handles, or credentials.
 */
export type SocialMetricObservation = Readonly<{
  schemaVersion: "social-metric-v1";
  observationId: string;
  sourceSystem: SocialMetricSource;
  metric: SocialMetricName;
  scope: SocialMetricScope;
  subjectRef: string;
  windowStart: string | null;
  windowEnd: string | null;
  valueKind: SocialMetricValueKind;
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  modelId: string | null;
  modelVersion: string;
  observedAt: string;
  computedAt: string;
  coverageStatus: SocialMetricCoverage;
  evidenceCount: number;
  supersedesObservationId: string | null;
  evidenceRef: string;
}>;

function requiredString(value: unknown, field: string, max = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError("Invalid " + field);
  }
  return value;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new TypeError("Invalid " + field);
  }
  return new Date(value).toISOString();
}

function count(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError("Invalid " + field);
  }
  return value;
}

function nullableCount(value: unknown, field: string): number | null {
  return value === null ? null : count(value, field);
}

function nullableRatio(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new TypeError("Invalid metric value");
  }
  return value;
}

export function validateSocialMetricObservation(
  input: SocialMetricObservation,
): SocialMetricObservation {
  if (!input || input.schemaVersion !== "social-metric-v1") {
    throw new TypeError("Unsupported social metric schema version");
  }
  const sourceSystem = input.sourceSystem;
  if (sourceSystem !== "tg" && sourceSystem !== "x") throw new TypeError("Invalid sourceSystem");
  const metric = input.metric;
  if (!["copypasta_ratio", "scam_ratio", "bot_ratio"].includes(metric)) {
    throw new TypeError("Invalid metric");
  }
  if (metric === "copypasta_ratio" && sourceSystem !== "tg") {
    throw new TypeError("copypasta_ratio is only defined for Telegram");
  }
  if (metric === "bot_ratio" && sourceSystem !== "x" && sourceSystem !== "tg") {
    throw new TypeError("Invalid bot metric source");
  }
  const scope = input.scope;
  if (!["channel_day", "author_window", "author_lifetime", "token_day", "message"].includes(scope)) {
    throw new TypeError("Invalid scope");
  }
  const subjectRef = requiredString(input.subjectRef, "subjectRef");
  if (/\s/.test(subjectRef) || /https?:\/\//i.test(subjectRef)) {
    throw new TypeError("subjectRef must be a stable opaque reference");
  }
  if (scope === "channel_day" && (sourceSystem !== "tg" || !/^tg:source:-?[1-9][0-9]{0,19}$/.test(subjectRef))) {
    throw new TypeError("channel_day requires a stable Telegram source peer reference");
  }
  if ((scope === "author_window" || scope === "author_lifetime") &&
      !new RegExp("^" + sourceSystem + ":author:[1-9][0-9]{0,24}$").test(subjectRef)) {
    throw new TypeError("author scope requires a stable numeric author reference");
  }
  if (scope === "message") {
    const messagePattern = sourceSystem === "x"
      ? /^x:tweet:[1-9][0-9]{0,24}$/
      : /^tg:message:-?[1-9][0-9]{0,19}:[1-9][0-9]*$/;
    if (!messagePattern.test(subjectRef)) throw new TypeError("message scope requires a stable source message reference");
  }
  if (scope === "token_day" && !/^solana:[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(subjectRef)) {
    throw new TypeError("token_day subjectRef must be a canonical Solana token ID");
  }
  const windowStart = input.windowStart === null ? null : timestamp(input.windowStart, "windowStart");
  const windowEnd = input.windowEnd === null ? null : timestamp(input.windowEnd, "windowEnd");
  if (scope === "message" || scope === "author_lifetime") {
    if (windowStart !== null || windowEnd !== null) throw new TypeError("Message and author_lifetime scopes must not declare an aggregate window");
  } else if (windowStart === null || windowEnd === null || windowStart >= windowEnd) {
    throw new TypeError("Aggregate scopes require a valid half-open window");
  }
  const valueKind = input.valueKind;
  if (valueKind !== "ratio" && valueKind !== "probability") throw new TypeError("Invalid valueKind");
  const numerator = nullableCount(input.numerator, "numerator");
  const denominator = nullableCount(input.denominator, "denominator");
  const value = nullableRatio(input.value);
  if (valueKind === "ratio") {
    if (numerator === null || denominator === null) throw new TypeError("Ratios require numerator and denominator");
    if (numerator > denominator) throw new TypeError("Ratio numerator cannot exceed denominator");
    const expected = denominator === 0 ? null : numerator / denominator;
    if (expected === null ? value !== null : value === null || Math.abs(value - expected) > 1e-9) {
      throw new TypeError("Ratio value must match numerator / denominator");
    }
  } else if (numerator !== null || denominator !== null || value === null) {
    throw new TypeError("Probabilities require a value and must not carry ratio counts");
  }
  const modelId = input.modelId === null ? null : requiredString(input.modelId, "modelId", 128);
  const modelVersion = requiredString(input.modelVersion, "modelVersion", 128);
  const observedAt = timestamp(input.observedAt, "observedAt");
  const computedAt = timestamp(input.computedAt, "computedAt");
  if (computedAt > observedAt) throw new TypeError("computedAt cannot be after observedAt");
  const coverageStatus = input.coverageStatus;
  if (!["complete", "partial", "unknown"].includes(coverageStatus)) throw new TypeError("Invalid coverageStatus");
  if (coverageStatus === "complete" && windowEnd !== null && observedAt < windowEnd) {
    throw new TypeError("Complete aggregate coverage cannot be known before windowEnd");
  }
  const evidenceCount = count(input.evidenceCount, "evidenceCount");
  const supersedesObservationId = input.supersedesObservationId === null
    ? null : requiredString(input.supersedesObservationId, "supersedesObservationId", 256);
  const evidenceRef = requiredString(input.evidenceRef, "evidenceRef", 512);
  if (/\s/.test(evidenceRef) || /https?:\/\//i.test(evidenceRef)) {
    throw new TypeError("evidenceRef must be an opaque reference");
  }
  if (scope === "message" && valueKind !== "probability") {
    throw new TypeError("Message-level classifier output must be a probability");
  }
  if (valueKind === "probability" && modelId === null) {
    throw new TypeError("Probability observations require a registered modelId");
  }
  return {
    ...input, subjectRef, windowStart, windowEnd, numerator, denominator, value,
    modelId, modelVersion, observedAt, computedAt, evidenceCount,
    supersedesObservationId, evidenceRef,
  };
}

/** Deterministic content hash for detecting observation-ID collisions on replay. */
export function socialMetricObservationFingerprint(input: SocialMetricObservation): string {
  const value = validateSocialMetricObservation(input);
  const canonical = Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}


/**
 * Persist one immutable observation inside the caller's existing destination
 * transaction. Returns true on insert and false on an identical replay.
 * An observation ID reused with different content is a hard collision.
 */
export async function recordSocialMetricObservation(
  tx: PgTransaction,
  input: SocialMetricObservation,
): Promise<boolean> {
  const observation = validateSocialMetricObservation(input);
  const fingerprint = socialMetricObservationFingerprint(observation);
  const inserted = await tx.query(`INSERT INTO social_metric_observations (
      observation_id,schema_version,source_system,metric,scope,subject_ref,
      window_start,window_end,value_kind,numerator,denominator,value,
      model_id,model_version,observed_at,computed_at,coverage_status,
      evidence_count,supersedes_observation_id,evidence_ref,observation_sha256
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21
    ) ON CONFLICT (observation_id) DO NOTHING RETURNING observation_id`, [
    observation.observationId,observation.schemaVersion,observation.sourceSystem,
    observation.metric,observation.scope,observation.subjectRef,
    observation.windowStart,observation.windowEnd,observation.valueKind,
    observation.numerator,observation.denominator,observation.value,
    observation.modelId,observation.modelVersion,observation.observedAt,
    observation.computedAt,observation.coverageStatus,observation.evidenceCount,
    observation.supersedesObservationId,observation.evidenceRef,fingerprint,
  ]);
  if (inserted.rows.length === 1) return true;
  const previous = await tx.query(
    "SELECT observation_sha256 FROM social_metric_observations WHERE observation_id=$1",
    [observation.observationId],
  );
  if (previous.rows.length !== 1 || previous.rows[0]?.observation_sha256 !== fingerprint) {
    throw new TypeError("Social metric observation ID collision");
  }
  return false;
}


export type SocialMetricAsOfRequest = Readonly<{
  sourceSystem: SocialMetricSource;
  metric: SocialMetricName;
  scope: SocialMetricScope;
  subjectRef: string;
  windowStart: string | null;
  windowEnd: string | null;
  asOf: string;
}>;

/**
 * Return the latest exact-scope observation that was both observed and
 * durably ingested by the requested cutoff. Scope, subject and UTC window
 * are exact-match dimensions; this function never promotes author/channel
 * evidence to token scope.
 */
export async function getSocialMetricObservationAsOf(
  tx: PgTransaction,
  request: SocialMetricAsOfRequest,
): Promise<SocialMetricObservation | null> {
  if (request.sourceSystem !== "tg" && request.sourceSystem !== "x") {
    throw new TypeError("Invalid social metric sourceSystem");
  }
  if (!["copypasta_ratio", "scam_ratio", "bot_ratio"].includes(request.metric)) {
    throw new TypeError("Invalid social metric metric");
  }
  if (request.metric === "copypasta_ratio" && request.sourceSystem !== "tg") {
    throw new TypeError("copypasta_ratio is only defined for Telegram");
  }
  if (!["channel_day", "author_window", "author_lifetime", "token_day", "message"].includes(request.scope)) {
    throw new TypeError("Invalid social metric scope");
  }
  const subjectRef = requiredString(request.subjectRef, "subjectRef");
  if (/\s/.test(subjectRef) || /https?:\/\//i.test(subjectRef)) {
    throw new TypeError("subjectRef must be a stable opaque reference");
  }
  if (request.scope === "channel_day" &&
      (request.sourceSystem !== "tg" || !/^tg:source:-?[1-9][0-9]{0,19}$/.test(subjectRef))) {
    throw new TypeError("channel_day requires a stable Telegram source peer reference");
  }
  if ((request.scope === "author_window" || request.scope === "author_lifetime") &&
      !new RegExp("^" + request.sourceSystem + ":author:[1-9][0-9]{0,24}$").test(subjectRef)) {
    throw new TypeError("author scope requires a stable numeric author reference");
  }
  if (request.scope === "token_day" && !/^solana:[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(subjectRef)) {
    throw new TypeError("token_day subjectRef must be a canonical Solana token ID");
  }
  if (request.scope === "message") {
    const pattern = request.sourceSystem === "x"
      ? /^x:tweet:[1-9][0-9]{0,24}$/
      : /^tg:message:-?[1-9][0-9]{0,19}:[1-9][0-9]*$/;
    if (!pattern.test(subjectRef)) throw new TypeError("message scope requires a stable source message reference");
  }
  const windowStart = request.windowStart === null ? null : timestamp(request.windowStart, "windowStart");
  const windowEnd = request.windowEnd === null ? null : timestamp(request.windowEnd, "windowEnd");
  if (request.scope === "message" || request.scope === "author_lifetime") {
    if (windowStart !== null || windowEnd !== null) throw new TypeError("This scope must not declare an aggregate window");
  } else if (windowStart === null || windowEnd === null || windowStart >= windowEnd) {
    throw new TypeError("Aggregate scopes require a valid half-open window");
  }
  const asOf = timestamp(request.asOf, "asOf");
  const result = await tx.query(
    `SELECT observation_id,schema_version,source_system,metric,scope,subject_ref,
       window_start,window_end,value_kind,numerator,denominator,value,model_id,
       model_version,observed_at,computed_at,coverage_status,evidence_count,
       supersedes_observation_id,evidence_ref
     FROM social_metric_observations
     WHERE source_system=$1 AND metric=$2 AND scope=$3 AND subject_ref=$4
       AND window_start IS NOT DISTINCT FROM $5::timestamptz
       AND window_end IS NOT DISTINCT FROM $6::timestamptz
       AND observed_at <= $7::timestamptz AND created_at <= $7::timestamptz
     ORDER BY observed_at DESC,created_at DESC,observation_id DESC
     LIMIT 1`,
    [request.sourceSystem,request.metric,request.scope,subjectRef,windowStart,windowEnd,asOf],
  );
  const row = result.rows[0];
  if (!row) return null;
  const dateValue = (value: unknown, field: string): string | null =>
    value === null ? null : timestamp(value instanceof Date ? value.toISOString() : value, field);
  const numericValue = (value: unknown, field: string): number | null => {
    if (value === null) return null;
    const number = typeof value === "number" ? value : Number(value);
    if (!Number.isSafeInteger(number) && (field !== "value" || !Number.isFinite(number))) {
      throw new TypeError("Invalid stored social metric " + field);
    }
    return number;
  };
  const observation: SocialMetricObservation = {
    schemaVersion: row.schema_version as "social-metric-v1",
    observationId: String(row.observation_id),
    sourceSystem: row.source_system as SocialMetricSource,
    metric: row.metric as SocialMetricName,
    scope: row.scope as SocialMetricScope,
    subjectRef: String(row.subject_ref),
    windowStart: dateValue(row.window_start,"window_start"),
    windowEnd: dateValue(row.window_end,"window_end"),
    valueKind: row.value_kind as SocialMetricValueKind,
    numerator: numericValue(row.numerator,"numerator"),
    denominator: numericValue(row.denominator,"denominator"),
    value: numericValue(row.value,"value"),
    modelId: row.model_id === null ? null : String(row.model_id),
    modelVersion: String(row.model_version),
    observedAt: dateValue(row.observed_at,"observed_at")!,
    computedAt: dateValue(row.computed_at,"computed_at")!,
    coverageStatus: row.coverage_status as SocialMetricCoverage,
    evidenceCount: numericValue(row.evidence_count,"evidence_count")!,
    supersedesObservationId: row.supersedes_observation_id === null
      ? null : String(row.supersedes_observation_id),
    evidenceRef: String(row.evidence_ref),
  };
  return validateSocialMetricObservation(observation);
}
