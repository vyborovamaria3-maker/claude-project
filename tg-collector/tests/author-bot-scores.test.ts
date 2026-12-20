import assert from "node:assert/strict";
import { test } from "node:test";
import {
  refreshTelegramAuthorBotScores,
  scoreTelegramAuthorBehavior,
  TG_AUTHOR_BOT_SCORE_VERSION,
} from "../src/analytics/author-bot-scores.js";

const sufficient = {
  messageCount: 60, activeDays: 8, sourceCount: 3,
  crossAuthorCopyRatio: 0.8, rapidBurstRatio: 0.5,
  interMessageGapCv: 0.5, intervalCount: 59,
};

test("author behavior score is a bounded heuristic, not a calibrated probability", () => {
  assert.equal(scoreTelegramAuthorBehavior(sufficient), 0.665);
  assert.equal(scoreTelegramAuthorBehavior({
    ...sufficient, crossAuthorCopyRatio: 0, rapidBurstRatio: 0, interMessageGapCv: 0.2,
  }), 0.12);
  assert.equal(scoreTelegramAuthorBehavior({
    ...sufficient, messageCount: 29,
  }), null);
  assert.equal(scoreTelegramAuthorBehavior({
    ...sufficient, activeDays: 2,
  }), null);
  assert.equal(scoreTelegramAuthorBehavior({
    ...sufficient, intervalCount: 19,
  }), null);
  assert.throws(() => scoreTelegramAuthorBehavior({
    ...sufficient, crossAuthorCopyRatio: 1.1,
  }), /Invalid author behavior ratio/);
});

test("author score refresh is bounded, stable-ID-only, deletion-aware and local shadow", async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const asOf = new Date("2026-12-01T00:00:00.000Z");
  const tx = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("WITH eligible AS")) return { rows: [{
        author_id: "123456789", message_count: "60", active_days: "8", source_count: "3",
        cross_author_copy_ratio: "0.8", rapid_burst_ratio: "0.5",
        inter_message_gap_cv: "0.5", interval_count: "59",
        computed_at: "2026-12-01T00:00:01.000Z",
      }] };
      if (sql.includes("INSERT INTO tg_author_bot_scores")) return { rows: [] };
      throw new Error("unexpected query");
    },
  } as any;
  const result = await refreshTelegramAuthorBotScores(tx, { windowDays: 30, asOf });
  assert.deepEqual(result, { scored: 1 });
  const select = calls.find((call) => call.sql.includes("WITH eligible AS"))!;
  assert.match(select.sql, /m\.deleted_at IS NULL/);
  assert.match(select.sql, /CASE WHEN fp\.cluster_id IS NOT NULL THEN fp\.fingerprint END/);
  assert.match(select.sql, /m\.sender_id ~ '\^\[1-9\]\[0-9\]\{0,24\}\$'/);
  assert.match(select.sql, /m\.posted_at <= \$1::timestamptz/);
  assert.match(select.sql, /LIMIT 10000/);
  assert.equal(select.params[0], asOf.toISOString());
  const insert = calls.find((call) => call.sql.includes("INSERT INTO tg_author_bot_scores"))!;
  assert.equal(insert.params[0], "123456789");
  assert.equal(insert.params[1], 0.665);
  const stored = JSON.parse(String(insert.params[2]));
  assert.equal(stored.scoreKind, "uncalibrated_behavioral_anomaly_index");
  assert.equal(insert.params[3], TG_AUTHOR_BOT_SCORE_VERSION);
  assert.equal(calls.length, 2, "uncalibrated local score must not be exported as a bot probability");
});

test("author score refresh rejects unbounded windows", async () => {
  await assert.rejects(
    refreshTelegramAuthorBotScores({ query: async () => ({ rows: [] }) } as any, { windowDays: 365 }),
    /windowDays must be an integer/,
  );
});
