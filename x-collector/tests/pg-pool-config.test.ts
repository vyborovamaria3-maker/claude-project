import assert from "node:assert/strict";
import { test } from "node:test";
import { createPgPoolOptions } from "../lib/trade/pg-pool-config";

test("X Collector PostgreSQL pool preserves existing defaults", () => {
  assert.deepEqual(createPgPoolOptions({}), {
    max: 20, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000,
    application_name: "collector", statement_timeout: 60_000,
  });
});

test("X Collector PostgreSQL pool accepts bounded overrides and truncates application name", () => {
  const options = createPgPoolOptions({
    PG_POOL_MAX: "32", PG_POOL_IDLE_TIMEOUT_MS: "45000",
    PG_POOL_CONNECTION_TIMEOUT_MS: "8000", PG_STATEMENT_TIMEOUT_MS: "90000",
    WORKER_ID: "worker-".repeat(12),
  });
  assert.equal(options.max, 32);
  assert.equal(options.idleTimeoutMillis, 45_000);
  assert.equal(options.connectionTimeoutMillis, 8_000);
  assert.equal(options.statement_timeout, 90_000);
  assert.equal(options.application_name.length, 63);
});

test("X Collector PostgreSQL pool rejects unsafe numeric overrides", () => {
  for (const value of ["0", "-1", "51", "1.5", "NaN", "999999"]) {
    assert.throws(() => createPgPoolOptions({ PG_POOL_MAX: value }), /PG_POOL_MAX/);
  }
  assert.throws(() => createPgPoolOptions({ PG_STATEMENT_TIMEOUT_MS: "100" }), /PG_STATEMENT_TIMEOUT_MS/);
});
