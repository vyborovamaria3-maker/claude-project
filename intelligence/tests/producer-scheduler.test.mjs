import { EventEmitter } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseProducerPlan, parseLastJsonObject, executeProducerCycle,
  runProducerScheduler, runProducerCommand,
} from "../scripts/producer-scheduler.mjs";

const baseEnv = {
  INTELLIGENCE_PRODUCERS_ENABLED: "true",
  INTELLIGENCE_X_MINT_VERIFIER_ENABLED: "true",
  INTELLIGENCE_TG_TOKEN_RESOLVER_ENABLED: "true",
  X_INTELLIGENCE_OUTBOX_ENABLED: "true",
  X_INTELLIGENCE_TOKEN_LINKS_ENABLED: "true",
  X_INTELLIGENCE_MINT_VERIFY_ENABLED: "true",
  TG_INTELLIGENCE_OUTBOX_ENABLED: "true",
  TG_INTELLIGENCE_TOKEN_LINKS_ENABLED: "true",
  X_SOURCE_DATABASE_URL: "postgresql://x-source.invalid/db",
  TG_SOURCE_DATABASE_URL: "postgresql://tg-source.invalid/db",
  ALCHEMY_SOLANA_RPC_URL: "https://solana.example/rpc",
  INTELLIGENCE_PRODUCER_DAILY_RPC_BUDGET: "1000",
};

test("producer plan is opt-in, source-scoped and bounded", () => {
  assert.deepEqual(parseProducerPlan({}, ["x", "tg", "blockchain"]), []);
  const jobs = parseProducerPlan(baseEnv, ["x", "tg", "blockchain"]);
  assert.deepEqual(jobs.map(job => job.name), ["x-mint-verifier", "tg-token-resolver"]);
  assert.equal(jobs[0].limit, 20);
  assert.equal(jobs[0].maxRpc, 20);
  assert.equal(jobs[1].limit, 100);
  assert.equal(jobs[0].dailyRpcBudget, 1000);
  assert.equal(jobs.every(job => job.timeoutMs > 0 && job.intervalMs > 0), true);
  assert.throws(() => parseProducerPlan({ ...baseEnv, INTELLIGENCE_PRODUCER_DAILY_RPC_BUDGET: "119" }), /daily_rpc_budget_below_one_batch/);
});

test("producer plan rejects partial opt-in, missing source and unsafe RPC settings", () => {
  assert.throws(() => parseProducerPlan({
    INTELLIGENCE_X_MINT_VERIFIER_ENABLED: "true",
  }), /master_opt_in_required/);
  assert.throws(() => parseProducerPlan({
    ...baseEnv, INTELLIGENCE_X_MINT_VERIFIER_ENABLED: "false",
    INTELLIGENCE_TG_TOKEN_RESOLVER_ENABLED: "false",
  }), /source_opt_in_required/);
  assert.throws(() => parseProducerPlan(baseEnv, ["tg", "blockchain"]), /requires_x_delivery_source/);
  assert.throws(() => parseProducerPlan(baseEnv, ["x", "blockchain"]), /requires_tg_delivery_source/);
  assert.throws(() => parseProducerPlan({
    ...baseEnv, X_INTELLIGENCE_MINT_VERIFY_ENABLED: "false",
  }), /source_opt_in_required/);
  assert.throws(() => parseProducerPlan({
    ...baseEnv, ALCHEMY_SOLANA_RPC_URL: "http://solana.example",
  }), /invalid_alchemy_rpc_configuration/);
  assert.throws(() => parseProducerPlan({
    ...baseEnv, X_MINT_VERIFY_MAX_RPC: "2",
  }), /invalid_x_mint_verify_max_rpc/);
  assert.throws(() => parseProducerPlan({
    ...baseEnv, TG_TOKEN_RESOLVER_LIMIT: "101",
  }), /invalid_tg_token_resolver_limit/);
  assert.throws(() => parseProducerPlan({
    ...baseEnv, X_MINT_VERIFY_MAX_RPC: "31",
  }), /invalid_x_mint_verify_max_rpc/);
  const noBudget = { ...baseEnv }; delete noBudget.INTELLIGENCE_PRODUCER_DAILY_RPC_BUDGET;
  assert.throws(() => parseProducerPlan(noBudget), /invalid_intelligence_producer_daily_rpc_budget/);
});

test("child output parser returns only the final JSON object", () => {
  assert.deepEqual(parseLastJsonObject("warning: provider deferred\n{\"checked\":2,\"verified\":1}\n"), {
    checked: 2, verified: 1,
  });
  assert.equal(parseLastJsonObject("not json\n"), null);
  assert.equal(parseLastJsonObject("[1,2]"), null);
});

test("X producer cycle persists a monotonic cursor and only safe counters", async () => {
  const queries = [];
  const pool = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (sql.startsWith("SELECT cursor")) {
        return { rows: [{ cursor: "100", consecutive_failures: 2 }] };
      }
      if (sql.startsWith("INSERT INTO intelligence_producer_rpc_budget")) {
        return { rows: [{ usage_day: "2026-12-02" }] };
      }
      if (sql.startsWith("UPDATE intelligence_producer_rpc_budget")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    },
  };
  const job = { name: "x-mint-verifier", cursorBased: true, rpcReservation: 20, dailyRpcBudget: 1000 };
  const reports = [];
  const result = await executeProducerCycle({
    pool, job, signal: new AbortController().signal,
    execute: async (_job, cursor) => {
      assert.equal(cursor, "100");
      return {
        mode: "execute", selected: 5, scanned: 5, candidates: 2,
        requests: 1, verified: 1, rejected: 0, deferred: 0,
        emitted: 1, skipped: 0, nextCursor: "120",
        budgetHit: false, haltedReason: null,
      };
    },
    onReport: event => reports.push(event),
  });
  assert.equal(result.status, "succeeded");
  assert.equal(result.cursor, "120");
  assert.equal(result.consecutiveFailures, 0);
  assert.equal(queries.length, 5);
  assert.equal(queries[4].values[1], "120");
  assert.deepEqual(reports[0], {
    kind: "producer", producer: "x-mint-verifier", status: "succeeded",
    consecutiveFailures: 0, rpcRequests: 1, selected: 5, scanned: 5, candidates: 2,
    requests: 1, verified: 1, rejected: 0, deferred: 0, emitted: 1,
    skipped: 0, budgetHit: false, haltedReason: null, cursor: "120",
  });
});

test("failed producer leaves the durable cursor unchanged and records a redacted code", async () => {
  const queries = [];
  const pool = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (sql.startsWith("SELECT cursor")) {
        return { rows: [{ cursor: "500", consecutive_failures: 1 }] };
      }
      if (sql.startsWith("INSERT INTO intelligence_producer_rpc_budget")) {
        return { rows: [{ usage_day: "2026-12-02" }] };
      }
      if (sql.startsWith("UPDATE intelligence_producer_rpc_budget")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    },
  };
  const result = await executeProducerCycle({
    pool, job: { name: "x-mint-verifier", cursorBased: true, rpcReservation: 20, dailyRpcBudget: 1000 },
    signal: new AbortController().signal,
    execute: async () => { throw new Error("private connection detail: redacted-marker"); },
  });
  assert.equal(result.status, "failed");
  assert.equal(result.cursor, "500");
  assert.equal(result.consecutiveFailures, 2);
  assert.equal(queries[4].values[1], "500");
  assert.equal(queries[4].values[4], "producer_execution_failed");
  assert.equal(JSON.stringify(queries).includes("redacted-marker"), false);
});

test("TG partial result is recorded without inventing a cursor", async () => {
  const queries = [];
  const pool = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (sql.startsWith("SELECT cursor")) {
        return { rows: [{ cursor: "0", consecutive_failures: 0 }] };
      }
      if (sql.startsWith("INSERT INTO intelligence_producer_rpc_budget")) {
        return { rows: [{ usage_day: "2026-12-02" }] };
      }
      if (sql.startsWith("UPDATE intelligence_producer_rpc_budget")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    },
  };
  const result = await executeProducerCycle({
    pool, job: { name: "tg-token-resolver", cursorBased: false, rpcReservation: 100, dailyRpcBudget: 1000 },
    signal: new AbortController().signal,
    execute: async () => ({ checked: 10, verified: 4, rejected: 3, deferred: 3 }),
  });
  assert.equal(result.status, "partial");
  assert.equal(result.cursor, "0");
  assert.equal(queries[4].values[1], "0");
  assert.equal(queries[4].values[2], "partial");
});


test("daily RPC budget pauses a producer before it can spawn a child", async () => {
  const queries = [];
  let executed = false;
  const pool = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (sql.startsWith("SELECT cursor")) {
        return { rows: [{ cursor: "700", consecutive_failures: 3 }] };
      }
      if (sql.startsWith("INSERT INTO intelligence_producer_rpc_budget")) {
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const result = await executeProducerCycle({
    pool,
    job: {
      name: "x-mint-verifier", cursorBased: true,
      rpcReservation: 20, dailyRpcBudget: 100,
    },
    signal: new AbortController().signal,
    execute: async () => { executed = true; return {}; },
  });
  assert.equal(result.status, "paused_budget");
  assert.equal(result.cursor, "700");
  assert.equal(executed, false);
  assert.equal(queries[2].values[0], 20);
  assert.equal(queries[3].values[2], "paused_budget");
  assert.equal(queries[3].values[4], "daily_rpc_budget_exhausted");
});


function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.killed = false;
  child.kill = signal => {
    child.killed = true;
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };
  return child;
}

test("producer child runs without a shell and returns only its JSON result", async () => {
  const child = fakeChild();
  const controller = new AbortController();
  const job = {
    source: "x", cwd: "/repo/x-collector",
    script: "scripts/verify-x-token-links.ts",
    sourceDatabaseUrl: "postgresql://source.invalid/db",
    rpcUrl: "https://solana.example/rpc", timeoutMs: 1000,
    args: cursor => ["--execute", "--cursor=" + cursor],
  };
  let spawnOptions;
  const resultPromise = runProducerCommand(job, "123", controller.signal,
    (command, args, options) => {
      assert.equal(command, process.execPath);
      assert.deepEqual(args, [
        "--import", "tsx", "scripts/verify-x-token-links.ts",
        "--execute", "--cursor=123",
      ]);
      spawnOptions = options;
      queueMicrotask(() => {
        child.stdout.emit("data", Buffer.from(
          "warning: skipped row\n{\"mode\":\"execute\",\"nextCursor\":\"123\"}\n",
        ));
        child.emit("close", 0, null);
      });
      return child;
    });
  const result = await resultPromise;
  assert.equal(result.mode, "execute");
  assert.equal(result.nextCursor, "123");
  assert.equal(spawnOptions.cwd, job.cwd);
  assert.equal(spawnOptions.env.DATABASE_URL, job.sourceDatabaseUrl);
  assert.equal(spawnOptions.env.ALCHEMY_SOLANA_RPC_URL, job.rpcUrl);
  assert.equal(spawnOptions.env.CONFIG_FILE.endsWith("intelligence-scheduled.json"), true);
  assert.equal(spawnOptions.env.X_INTELLIGENCE_OUTBOX_ENABLED, "true");
  assert.equal(spawnOptions.env.X_INTELLIGENCE_TOKEN_LINKS_ENABLED, "true");
  assert.equal(spawnOptions.env.TG_SOURCE_DATABASE_URL, undefined);
  assert.equal(spawnOptions.env.X_SOURCE_DATABASE_URL, undefined);
  assert.equal(spawnOptions.env.INTELLIGENCE_DATABASE_URL, undefined);
  assert.equal(spawnOptions.env.DOTENV_CONFIG_QUIET, "true");
  assert.equal(spawnOptions.shell, undefined);
});

test("Telegram producer child receives only its own gates and no-migration arguments", async () => {
  const child = fakeChild();
  const controller = new AbortController();
  const job = {
    source: "tg", cwd: "/repo/tg-collector",
    script: "src/analytics/resolve-token-candidates.ts",
    sourceDatabaseUrl: "postgresql://tg-source.invalid/db",
    rpcUrl: "https://solana.example/rpc", timeoutMs: 1000,
    args: () => ["--scheduled", "--no-migrate", "--limit=100"],
  };
  let spawnArgs;
  let spawnEnv;
  const pending = runProducerCommand(job, "0", controller.signal,
    (_command, args, options) => {
      spawnArgs = args;
      spawnEnv = options.env;
      queueMicrotask(() => {
        child.stdout.emit("data", Buffer.from(
          "{\"checked\":1,\"verified\":1,\"rejected\":0,\"deferred\":0}\n",
        ));
        child.emit("close", 0, null);
      });
      return child;
    });
  const result = await pending;
  assert.equal(result.checked, 1);
  assert.deepEqual(spawnArgs.slice(-3), ["--scheduled", "--no-migrate", "--limit=100"]);
  assert.equal(spawnEnv.TG_TOKEN_RESOLVER_ENABLED, "true");
  assert.equal(spawnEnv.TG_INTELLIGENCE_OUTBOX_ENABLED, "true");
  assert.equal(spawnEnv.TG_INTELLIGENCE_TOKEN_LINKS_ENABLED, "true");
  assert.equal(spawnEnv.X_INTELLIGENCE_OUTBOX_ENABLED, undefined);
  assert.equal(spawnEnv.X_SOURCE_DATABASE_URL, undefined);
});

test("producer child timeout terminates the child and exposes only a stable error code", async () => {
  const child = fakeChild();
  const job = {
    source: "tg", cwd: "/repo/tg-collector",
    script: "src/analytics/resolve-token-candidates.ts",
    sourceDatabaseUrl: "postgresql://source.invalid/db",
    rpcUrl: "https://solana.example/rpc", timeoutMs: 5,
    args: () => ["--scheduled", "--no-migrate"],
  };
  await assert.rejects(
    runProducerCommand(job, "0", new AbortController().signal, () => child),
    /producer_timeout/,
  );
  assert.equal(child.killed, true);
});

test("producer child escalates from SIGTERM to SIGKILL if it does not exit", async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.killed = false;
  const signals = [];
  child.kill = signal => {
    signals.push(signal);
    child.killed = true;
    if (signal === "SIGKILL") queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };
  const job = {
    source: "x", cwd: "/repo/x-collector",
    script: "scripts/verify-x-token-links.ts",
    sourceDatabaseUrl: "postgresql://source.invalid/db",
    rpcUrl: "https://solana.example/rpc", timeoutMs: 5,
    args: () => ["--execute"],
  };
  await assert.rejects(
    runProducerCommand(job, "0", new AbortController().signal, () => child, { killGraceMs: 5 }),
    /producer_timeout/,
  );
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
});

test("producer child abort is propagated without exposing child output", async () => {
  const child = fakeChild();
  const controller = new AbortController();
  const job = {
    source: "x", cwd: "/repo/x-collector",
    script: "scripts/verify-x-token-links.ts",
    sourceDatabaseUrl: "postgresql://source.invalid/db",
    rpcUrl: "https://solana.example/rpc", timeoutMs: 1000,
    args: () => ["--execute"],
  };
  const pending = runProducerCommand(job, "0", controller.signal, () => child);
  controller.abort();
  await assert.rejects(pending, /producer_aborted/);
  assert.equal(child.killed, true);
});

test("producer scheduler acquires and releases a process-wide PostgreSQL advisory lock", async () => {
  const calls = [];
  let released = false;
  const lockClient = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      return { rows: sql.includes("pg_try_advisory_lock") ? [{ acquired: true }] : [] };
    },
    release() { released = true; },
  };
  const pool = {
    async connect() { return lockClient; },
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT cursor")) {
        return { rows: [{ cursor: "0", consecutive_failures: 0 }] };
      }
      if (sql.startsWith("INSERT INTO intelligence_producer_rpc_budget")) {
        return { rows: [{ usage_day: "2026-12-02" }] };
      }
      if (sql.startsWith("UPDATE intelligence_producer_rpc_budget")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    },
  };
  const controller = new AbortController();
  const result = await runProducerScheduler({
    pool,
    signal: controller.signal,
    jobs: [{
      name: "tg-token-resolver", cursorBased: false,
      rpcReservation: 1, dailyRpcBudget: 1000,
      intervalMs: 1000, retryBaseMs: 1000, retryMaxMs: 2000,
    }],
    execute: async () => ({ checked: 1, verified: 1, rejected: 0, deferred: 0 }),
    onReport: () => controller.abort(),
  });
  assert.deepEqual(result, { jobs: 1, stopped: true });
  assert.equal(calls.some(call => call.sql.includes("pg_try_advisory_lock")), true);
  assert.equal(calls.some(call => call.sql.includes("pg_advisory_unlock")), true);
  assert.equal(released, true);
});
