import test from "node:test";
import assert from "node:assert/strict";
import {
  validateSocialMetricObservation,
  socialMetricObservationFingerprint,
  recordSocialMetricObservation,
  ingestDestinationEvent,
  getSocialMetricObservationAsOf,
  getSocialMetricAvailability,
} from "../dist/index.js";

const base = {
  schemaVersion: "social-metric-v1",
  observationId: "tg:channel:123:copypasta:2026-10-22:v1",
  sourceSystem: "tg",
  metric: "copypasta_ratio",
  scope: "channel_day",
  subjectRef: "tg:source:123",
  windowStart: "2026-10-22T00:00:00Z",
  windowEnd: "2026-10-23T00:00:00Z",
  valueKind: "ratio",
  numerator: 2,
  denominator: 10,
  value: 0.2,
  modelId: null,
  modelVersion: "normalized-exact-v3",
  observedAt: "2026-10-23T00:05:00Z",
  computedAt: "2026-10-23T00:04:00Z",
  coverageStatus: "complete",
  evidenceCount: 10,
  supersedesObservationId: null,
  evidenceRef: "tg:metrics:channel:123:2026-10-22",
};

test("validates and canonicalizes a channel/day empirical ratio", () => {
  const result = validateSocialMetricObservation(base);
  assert.equal(result.value, 0.2);
  assert.equal(result.windowStart, "2026-10-22T00:00:00.000Z");
  assert.match(socialMetricObservationFingerprint(base), /^[a-f0-9]{64}$/);
});

test("rejects invalid numerator, denominator, and ratio mismatch", () => {
  assert.throws(() => validateSocialMetricObservation({ ...base, numerator: 11 }), /cannot exceed/);
  assert.throws(() => validateSocialMetricObservation({ ...base, value: 0.3 }), /must match/);
  assert.throws(() => validateSocialMetricObservation({ ...base, denominator: 0, numerator: 0, value: 0 }), /must match/);
});

test("allows complete zero-coverage windows without manufacturing a zero ratio", () => {
  const result = validateSocialMetricObservation({
    ...base, numerator: 0, denominator: 0, value: null, evidenceCount: 0,
  });
  assert.equal(result.value, null);
  assert.equal(result.coverageStatus, "complete");
});

test("rejects complete aggregate coverage known before the window ends", () => {
  assert.throws(() => validateSocialMetricObservation({
    ...base, observedAt: "2026-10-22T23:59:59Z", computedAt: "2026-10-22T23:59:58Z",
  }), /before windowEnd/);
});

test("rejects channel-level observations masquerading as token-day evidence", () => {
  assert.throws(() => validateSocialMetricObservation({
    ...base, scope: "token_day", subjectRef: "tg:source:123",
  }), /canonical Solana token ID/);
});

test("accepts token/day scope only with canonical token subject", () => {
  const result = validateSocialMetricObservation({
    ...base,
    observationId: "tg:token:So11111111111111111111111111111111111111112:copy:2026-10-22:v1",
    scope: "token_day",
    subjectRef: "solana:So11111111111111111111111111111111111111112",
    evidenceRef: "tg:token-metrics:So11111111111111111111111111111111111111112:2026-10-22",
  });
  assert.equal(result.scope, "token_day");
});

test("message-level classifier outputs require model-backed probability and no aggregate window", () => {
  const message = {
    ...base,
    observationId: "x:tweet:123:bot:v1",
    sourceSystem: "x",
    metric: "bot_ratio",
    scope: "message",
    subjectRef: "x:tweet:123",
    windowStart: null,
    windowEnd: null,
    valueKind: "probability",
    numerator: null,
    denominator: null,
    value: 0.87,
    modelId: "x-bot-classifier",
    modelVersion: "v2",
    observedAt: "2026-10-22T00:01:00Z",
    computedAt: "2026-10-22T00:00:59Z",
    coverageStatus: "unknown",
    evidenceCount: 1,
    evidenceRef: "x:tweet:123",
  };
  assert.equal(validateSocialMetricObservation(message).value, 0.87);
  assert.throws(() => validateSocialMetricObservation({ ...message, modelId: null }), /registered modelId/);
  assert.throws(() => validateSocialMetricObservation({ ...message, windowStart: "2026-10-22T00:00:00Z" }), /must not declare/);
});

test("rejects non-opaque evidence references and computed timestamps after observation", () => {
  assert.throws(() => validateSocialMetricObservation({ ...base, evidenceRef: "https://example.com/raw-message" }), /opaque reference/);
  assert.throws(() => validateSocialMetricObservation({ ...base, computedAt: "2026-10-23T00:06:00Z" }), /after observedAt/);
});

test("fingerprint changes when a correction supersedes the original observation", () => {
  const corrected = {
    ...base,
    observationId: "tg:channel:123:copypasta:2026-10-22:v2",
    numerator: 3,
    value: 0.3,
    supersedesObservationId: base.observationId,
    observedAt: "2026-10-23T00:10:00Z",
    computedAt: "2026-10-23T00:09:00Z",
  };
  assert.notEqual(socialMetricObservationFingerprint(base), socialMetricObservationFingerprint(corrected));
});

test("supports cumulative author metrics without pretending they are token-day metrics", () => {
  const authorLifetime = {
    ...base,
    observationId: "x:author:123:scam:lifetime:v1",
    sourceSystem: "x",
    metric: "scam_ratio",
    scope: "author_lifetime",
    subjectRef: "x:author:123",
    windowStart: null,
    windowEnd: null,
    numerator: 2,
    denominator: 20,
    value: 0.1,
    observedAt: "2026-10-23T00:05:00Z",
    computedAt: "2026-10-23T00:04:00Z",
    evidenceRef: "x:author-reputation:123",
  };
  assert.equal(validateSocialMetricObservation(authorLifetime).scope, "author_lifetime");
  assert.throws(() => validateSocialMetricObservation({
    ...authorLifetime, windowStart: "2026-10-22T00:00:00Z",
  }), /must not declare an aggregate window/);
});


test("persists a metric observation and treats identical replay as idempotent", async () => {
  const inserted = [];
  const tx = {
    async query(sql, values = []) {
      if (sql.includes("INSERT INTO social_metric_observations")) {
        inserted.push(values);
        return { rows: [{ observation_id: values[0] }] };
      }
      throw new Error("unexpected query");
    },
  };
  assert.equal(await recordSocialMetricObservation(tx, base), true);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].length, 21);
});

test("rejects observation ID reuse with different content", async () => {
  const tx = {
    async query(sql) {
      if (sql.includes("INSERT INTO social_metric_observations")) return { rows: [] };
      if (sql.includes("SELECT observation_sha256")) return { rows: [{ observation_sha256: "0".repeat(64) }] };
      throw new Error("unexpected query");
    },
  };
  await assert.rejects(
    () => recordSocialMetricObservation(tx, base),
    /observation ID collision/,
  );
});

test("returns false for an identical previously stored observation", async () => {
  const fingerprint = socialMetricObservationFingerprint(base);
  const tx = {
    async query(sql) {
      if (sql.includes("INSERT INTO social_metric_observations")) return { rows: [] };
      if (sql.includes("SELECT observation_sha256")) return { rows: [{ observation_sha256: fingerprint }] };
      throw new Error("unexpected query");
    },
  };
  assert.equal(await recordSocialMetricObservation(tx, base), false);
});


test("delivery routes Telegram social metric events to typed persistence without registry timeline claims", async () => {
  const calls = [];
  const tx = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("INSERT INTO social_metric_observations")) {
        return { rows: [{ observation_id: values[0] }] };
      }
      throw new Error("unexpected query");
    },
  };
  const event = {
    sourceSystem: "tg",
    eventKind: "social_metric_observed",
    eventKey: base.observationId,
    schemaVersion: "social-metric-v1",
    createdAt: "2026-10-23T00:05:01Z",
    payload: { observation: base },
  };
  assert.equal(await ingestDestinationEvent(tx, event), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO social_metric_observations/);
});

test("delivery rejects metric events with source or event identity mismatch", async () => {
  const tx = { async query() { throw new Error("must not write"); } };
  await assert.rejects(() => ingestDestinationEvent(tx, {
    sourceSystem: "x",
    eventKind: "social_metric_observed",
    eventKey: base.observationId,
    schemaVersion: "social-metric-v1",
    createdAt: "2026-10-23T00:05:01Z",
    payload: { observation: base },
  }), /identity mismatch/);
  await assert.rejects(() => ingestDestinationEvent(tx, {
    sourceSystem: "tg",
    eventKind: "social_metric_observed",
    eventKey: "wrong-key",
    schemaVersion: "social-metric-v1",
    createdAt: "2026-10-23T00:05:01Z",
    payload: { observation: base },
  }), /identity mismatch/);
});


test("delivery accepts X author-window scam ratios through the typed evidence store", async () => {
  const calls = [];
  const tx = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("INSERT INTO social_metric_observations")) {
        return { rows: [{ observation_id: values[0] }] };
      }
      throw new Error("unexpected query");
    },
  };
  const observation = {
    ...base,
    observationId: "x:author:123:scam:2026-10-22:r0123456789abcdef",
    sourceSystem: "x",
    metric: "scam_ratio",
    scope: "author_window",
    subjectRef: "x:author:123",
    numerator: 1,
    denominator: 2,
    value: 0.5,
    modelVersion: "heuristic-v1:scam-score-threshold-0.5",
    observedAt: "2026-10-23T00:05:00Z",
    computedAt: "2026-10-23T00:04:00Z",
    coverageStatus: "unknown",
    evidenceCount: 2,
    evidenceRef: "x:author-scam:123:2026-10-22:heuristic-v1",
  };
  const event = {
    sourceSystem: "x",
    eventKind: "social_metric_observed",
    eventKey: observation.observationId,
    schemaVersion: "social-metric-v1",
    createdAt: "2026-10-23T00:05:01Z",
    payload: { observation },
  };
  assert.equal(await ingestDestinationEvent(tx, event), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO social_metric_observations/);
});


test("as-of reads require exact scope, subject, window and durable knowledge cutoff", async () => {
  const row = {
    observation_id: "x:author:123:scam:2026-10-22:r0123456789abcdef",
    schema_version: "social-metric-v1",
    source_system: "x",
    metric: "scam_ratio",
    scope: "author_window",
    subject_ref: "x:author:123",
    window_start: "2026-10-22T00:00:00Z",
    window_end: "2026-10-23T00:00:00Z",
    value_kind: "ratio",
    numerator: "1",
    denominator: "2",
    value: "0.5",
    model_id: null,
    model_version: "heuristic-v1:scam-score-threshold-0.5",
    observed_at: "2026-10-23T00:05:00Z",
    computed_at: "2026-10-23T00:04:00Z",
    coverage_status: "unknown",
    evidence_count: "2",
    supersedes_observation_id: null,
    evidence_ref: "x:author-scam:123:2026-10-22:heuristic-v1",
  };
  const queries = [];
  const tx = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      return Date.parse(values[6]) >= Date.parse(row.observed_at) ? { rows: [row] } : { rows: [] };
    },
  };
  const request = {
    sourceSystem: "x", metric: "scam_ratio", scope: "author_window",
    subjectRef: "x:author:123",
    windowStart: "2026-10-22T00:00:00Z",
    windowEnd: "2026-10-23T00:00:00Z",
    asOf: "2026-10-23T00:04:59Z",
  };
  assert.equal(await getSocialMetricObservationAsOf(tx, request), null);
  const result = await getSocialMetricObservationAsOf(tx, { ...request, asOf: "2026-10-23T00:05:01Z" });
  assert.equal(result.value, 0.5);
  assert.equal(result.subjectRef, "x:author:123");
  assert.equal(result.scope, "author_window");
  assert.match(queries[1].sql, /observed_at <= \$7::timestamptz AND created_at <= \$7::timestamptz/);
  assert.deepEqual(queries[1].values.slice(0, 6), [
    "x", "scam_ratio", "author_window", "x:author:123",
    "2026-10-22T00:00:00.000Z", "2026-10-23T00:00:00.000Z",
  ]);
});

test("as-of reads reject cross-scope attribution and malformed author identities", async () => {
  const tx = { async query() { throw new Error("must not query"); } };
  await assert.rejects(() => getSocialMetricObservationAsOf(tx, {
    sourceSystem: "x", metric: "scam_ratio", scope: "author_window",
    subjectRef: "@mutable_handle", windowStart: "2026-10-22T00:00:00Z",
    windowEnd: "2026-10-23T00:00:00Z", asOf: "2026-10-24T00:00:00Z",
  }), /stable numeric author reference/);
  await assert.rejects(() => getSocialMetricObservationAsOf(tx, {
    sourceSystem: "tg", metric: "copypasta_ratio", scope: "token_day",
    subjectRef: "tg:source:123", windowStart: "2026-10-22T00:00:00Z",
    windowEnd: "2026-10-23T00:00:00Z", asOf: "2026-10-24T00:00:00Z",
  }), /canonical Solana token ID/);
});


test("availability diagnostic reports per-day producer coverage without subject identifiers", async () => {
  let captured;
  const tx = {
    async query(sql, values) {
      captured = { sql, values };
      return { rows: [
        { day:"2026-10-22",source_system:"tg",metric:"copypasta_ratio",scope:"channel_day",
          producer_status:"verified",observations:"1",complete_observations:"0",
          partial_observations:"0",unknown_observations:"1",zero_denominator_observations:"0",
          evidence_count:"50",denominator_count:"50",latest_observed_at:"2026-10-23T00:05:00Z" },
        { day:"2026-10-22",source_system:"tg",metric:"bot_ratio",scope:"author_lifetime",
          producer_status:"unverified",observations:"0",complete_observations:"0",
          partial_observations:"0",unknown_observations:"0",zero_denominator_observations:"0",
          evidence_count:"0",denominator_count:"0",latest_observed_at:null },
        { day:"2026-10-22",source_system:"x",metric:"scam_ratio",scope:"author_window",
          producer_status:"unverified",observations:"2",complete_observations:"2",
          partial_observations:"0",unknown_observations:"0",zero_denominator_observations:"0",
          evidence_count:"20",denominator_count:"20",latest_observed_at:"2026-10-23T00:06:00Z" },
        { day:"2026-10-22",source_system:"tg",metric:"bot_ratio",scope:"author_lifetime",
          producer_status:"unverified",observations:"0",complete_observations:"0",
          partial_observations:"0",unknown_observations:"0",zero_denominator_observations:"0",
          evidence_count:"0",denominator_count:"0",latest_observed_at:null },
        { day:"2026-10-22",source_system:"x",metric:"bot_ratio",scope:"author_window",
          producer_status:"unverified",observations:"0",complete_observations:"0",
          partial_observations:"0",unknown_observations:"0",zero_denominator_observations:"0",
          evidence_count:"0",denominator_count:"0",latest_observed_at:null },
        { day:"2026-10-23",source_system:"x",metric:"scam_ratio",scope:"author_window",
          producer_status:"unverified",observations:"0",complete_observations:"0",
          partial_observations:"0",unknown_observations:"0",zero_denominator_observations:"0",
          evidence_count:"0",denominator_count:"0",latest_observed_at:null },
      ] };
    },
  };
  const rows = await getSocialMetricAvailability(tx, {
    fromDay:"2026-10-22",toDay:"2026-10-22",asOf:"2026-10-24T00:00:00Z",
  });
  assert.equal(rows.length,4);
  assert.equal(rows[0].availability,"unknown");
  assert.equal(rows[0].nullReason,"unknown_coverage");
  assert.equal(rows[1].availability,"available");
  assert.equal(rows[1].nullReason,null);
  assert.equal(rows[2].availability,"no_observation");
  assert.equal(rows[2].nullReason,"producer_not_verified");
  assert.equal(rows[2].sourceSystem,"tg");
  assert.equal(rows[3].availability,"no_observation");
  assert.equal(rows[3].nullReason,"producer_not_verified");
  assert.equal(rows[3].availability,"no_observation");
  assert.equal(rows[3].nullReason,"producer_not_verified");
  assert.match(captured.sql,/observed_at <= \$3::timestamptz AND created_at <= \$3::timestamptz/);
  assert.doesNotMatch(captured.sql,/subject_ref|evidence_ref|handle|text/i);
  assert.deepEqual(captured.values,["2026-10-22","2026-10-22","2026-10-24T00:00:00.000Z"]);
});

test("availability diagnostic rejects invalid or overlong ranges before querying", async () => {
  const tx = { async query() { throw new Error("must not query"); } };
  await assert.rejects(() => getSocialMetricAvailability(tx, {
    fromDay:"2026-10-23",toDay:"2026-10-22",asOf:"2026-10-24T00:00:00Z",
  }), /date range/);
  await assert.rejects(() => getSocialMetricAvailability(tx, {
    fromDay:"2026-01-01",toDay:"2026-04-02",asOf:"2026-10-24T00:00:00Z",
  }), /date range/);
});


test("delivery accepts Telegram author-lifetime bot probabilities with registered model identity",async()=>{
  const calls=[];
  const tx={
    async query(sql,values=[]){
      calls.push({sql,values});
      if(sql.includes("INSERT INTO social_metric_observations"))
        return {rows:[{observation_id:values[0]}]};
      throw new Error("unexpected query");
    },
  };
  const observation={
    ...base,
    observationId:"tg:author:123456789:bot:0123456789abcdef0123456789abcdef",
    sourceSystem:"tg",metric:"bot_ratio",scope:"author_lifetime",
    subjectRef:"tg:author:123456789",windowStart:null,windowEnd:null,
    valueKind:"probability",numerator:null,denominator:null,value:0.73,
    modelId:"tg-author-bot-score",modelVersion:"heuristic-v1",
    observedAt:"2026-10-23T00:05:00Z",computedAt:"2026-10-23T00:04:00Z",
    coverageStatus:"unknown",evidenceCount:24,
    evidenceRef:"tg:author-bot-score:123456789:0123456789abcdef01234567",
  };
  const event={
    sourceSystem:"tg",eventKind:"social_metric_observed",
    eventKey:observation.observationId,schemaVersion:"social-metric-v1",
    createdAt:"2026-10-23T00:05:01Z",payload:{observation},
  };
  assert.equal(await ingestDestinationEvent(tx,event),true);
  assert.equal(calls.length,1);
  assert.match(calls[0].sql,/INSERT INTO social_metric_observations/);
  assert.equal(calls[0].values[2],"tg");
  assert.equal(calls[0].values[3],"bot_ratio");
  assert.equal(calls[0].values[4],"author_lifetime");
});

test("delivery still rejects cross-source social metric combinations",async()=>{
  const tx={async query(){throw new Error("must not write");}};
  const observation={
    ...base,observationId:"x:author:123:copy:v1",
    sourceSystem:"x",metric:"copypasta_ratio",
    scope:"author_lifetime",subjectRef:"x:author:123",
    windowStart:null,windowEnd:null,coverageStatus:"unknown",
    observedAt:"2026-10-23T00:05:00Z",computedAt:"2026-10-23T00:04:00Z",
    evidenceRef:"x:author-copy:123",
  };
  await assert.rejects(()=>ingestDestinationEvent(tx,{
    sourceSystem:"x",eventKind:"social_metric_observed",
    eventKey:observation.observationId,schemaVersion:"social-metric-v1",
    createdAt:"2026-10-23T00:05:01Z",payload:{observation},
  }),/identity mismatch/);
});
