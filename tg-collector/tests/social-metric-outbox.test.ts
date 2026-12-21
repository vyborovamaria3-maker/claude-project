import assert from "node:assert/strict";
import { test } from "node:test";
import { emitTgChannelCopyRatioObservations } from "../src/analytics/social-metric-outbox.js";

test("emits channel/day copy ratio with explicit unknown coverage and opaque evidence", async () => {
  const previous = process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
  process.env.TG_INTELLIGENCE_OUTBOX_ENABLED = "true";
  const calls: Array<{ sql: string; values: readonly unknown[] }> = [];
  const tx = {
    async query(sql: string, values: readonly unknown[] = []) {
      calls.push({ sql, values });
      if (sql.includes("SELECT peer_id FROM tg_sources")) {
        return { rows: [{ peer_id: "-1001234567890" }] };
      }
      if (sql.includes("FROM tg_message_fingerprints fp")) {
        return { rows: [{
          clustered_messages: "10",
          unique_copy_clusters: "4",
          computed_at: "2026-10-23T00:04:00.000Z",
          observed_at: "2026-10-23T00:05:00.000Z",
        }] };
      }
      if (sql.includes("FROM outbox_events")) return { rows: [] };
      if (sql.includes("INSERT INTO outbox_events")) return { rows: [] };
      throw new Error("unexpected query: " + sql);
    },
  };
  try {
    assert.equal(await emitTgChannelCopyRatioObservations(tx as never, "7", ["2026-10-22"]), 1);
    const insert = calls.find((call) => call.sql.includes("INSERT INTO outbox_events"));
    assert.ok(insert);
    const payload = JSON.parse(String(insert.values[1]));
    const observation = payload.observation;
    assert.equal(observation.sourceSystem, "tg");
    assert.equal(observation.metric, "copypasta_ratio");
    assert.equal(observation.scope, "channel_day");
    assert.equal(observation.subjectRef, "tg:source:-1001234567890");
    assert.equal(observation.windowStart, "2026-10-22T00:00:00.000Z");
    assert.equal(observation.windowEnd, "2026-10-23T00:00:00.000Z");
    assert.equal(observation.numerator, 6);
    assert.equal(observation.denominator, 10);
    assert.equal(observation.value, 0.6);
    assert.equal(observation.coverageStatus, "unknown");
    assert.equal(observation.evidenceCount, 10);
    assert.equal(observation.supersedesObservationId, null);
    assert.equal(JSON.stringify(payload).includes("message text"), false);
  } finally {
    if (previous === undefined) delete process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.TG_INTELLIGENCE_OUTBOX_ENABLED = previous;
  }
});

test("does not manufacture a zero copy ratio when no messages are clusterable", async () => {
  const previous = process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
  process.env.TG_INTELLIGENCE_OUTBOX_ENABLED = "true";
  const calls: Array<{ sql: string; values: readonly unknown[] }> = [];
  const tx = {
    async query(sql: string, values: readonly unknown[] = []) {
      calls.push({ sql, values });
      if (sql.includes("SELECT peer_id FROM tg_sources")) return { rows: [{ peer_id: "12345" }] };
      if (sql.includes("FROM tg_message_fingerprints fp")) return { rows: [{
        clustered_messages: "0", unique_copy_clusters: "0",
        computed_at: "2026-10-23T00:04:00Z", observed_at: "2026-10-23T00:05:00Z",
      }] };
      if (sql.includes("FROM outbox_events")) return { rows: [] };
      if (sql.includes("INSERT INTO outbox_events")) return { rows: [] };
      throw new Error("unexpected query");
    },
  };
  try {
    assert.equal(await emitTgChannelCopyRatioObservations(tx as never, "8", ["2026-10-22"]), 1);
    const insert = calls.find((call) => call.sql.includes("INSERT INTO outbox_events"));
    const observation = JSON.parse(String(insert?.values[1])).observation;
    assert.equal(observation.numerator, 0);
    assert.equal(observation.denominator, 0);
    assert.equal(observation.value, null);
  } finally {
    if (previous === undefined) delete process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.TG_INTELLIGENCE_OUTBOX_ENABLED = previous;
  }
});

test("does not emit while Telegram Intelligence outbox is disabled", async () => {
  const previous = process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
  delete process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
  let calls = 0;
  try {
    assert.equal(await emitTgChannelCopyRatioObservations({ async query() { calls++; return { rows: [] }; } } as never, "7", ["2026-10-22"]), 0);
    assert.equal(calls, 0);
  } finally {
    if (previous !== undefined) process.env.TG_INTELLIGENCE_OUTBOX_ENABLED = previous;
  }
});
