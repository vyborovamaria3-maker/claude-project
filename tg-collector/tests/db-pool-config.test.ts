import assert from "node:assert/strict";
import { test } from "node:test";
import { createPgPoolOptions } from "../src/db-pool-config.js";

test("Telegram Collector PostgreSQL pool defaults remain conservative", () => {
  assert.deepEqual(createPgPoolOptions({}), {
    max: 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
  });
});

test("Telegram Collector PostgreSQL pool can be tuned within explicit safety bounds", () => {
  assert.deepEqual(createPgPoolOptions({
    TG_DB_POOL_MAX: "8", TG_DB_CONNECTION_TIMEOUT_MS: "7000", TG_DB_IDLE_TIMEOUT_MS: "60000",
  }), {
    max: 8, connectionTimeoutMillis: 7000, idleTimeoutMillis: 60000,
  });
});

test("invalid Telegram pool configuration fails at startup instead of overcommitting", () => {
  for (const value of ["0", "-1", "21", "1.5", "not-a-number"]) {
    assert.throws(() => createPgPoolOptions({ TG_DB_POOL_MAX: value }), /TG_DB_POOL_MAX/);
  }
  assert.throws(() => createPgPoolOptions({ TG_DB_CONNECTION_TIMEOUT_MS: "10" }), /TG_DB_CONNECTION_TIMEOUT_MS/);
});
