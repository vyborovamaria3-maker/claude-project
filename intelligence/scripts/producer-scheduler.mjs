import { spawn as nodeSpawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PRODUCER_LOCK_KEY = "826022520261202";
const MAX_CAPTURE_CHARS = 64 * 1024;
const KILL_GRACE_MS = 10_000;

function boundedInteger(env, name, fallback, min, max) {
  const raw = env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (raw === "" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError("invalid_" + name.toLowerCase());
  }
  return value;
}

function requiredEnvironment(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error("missing_" + name.toLowerCase());
  return value;
}

function validateAlchemyUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("invalid_alchemy_rpc_configuration"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("invalid_alchemy_rpc_configuration");
  }
  return url.href;
}

function assertFlags(env, names) {
  if (names.some(name => env[name] !== "true")) {
    throw new Error("producer_source_opt_in_required");
  }
}

export function parseProducerPlan(env = process.env, sources = ["x", "tg", "blockchain"]) {
  const masterEnabled = env.INTELLIGENCE_PRODUCERS_ENABLED === "true";
  const xEnabled = env.INTELLIGENCE_X_MINT_VERIFIER_ENABLED === "true";
  const tgEnabled = env.INTELLIGENCE_TG_TOKEN_RESOLVER_ENABLED === "true";

  if (!masterEnabled && (xEnabled || tgEnabled)) {
    throw new Error("producer_scheduler_master_opt_in_required");
  }
  if (masterEnabled && !xEnabled && !tgEnabled) {
    throw new Error("producer_scheduler_source_opt_in_required");
  }
  if (!masterEnabled) return [];

  const rpcUrl = validateAlchemyUrl(requiredEnvironment(env, "ALCHEMY_SOLANA_RPC_URL"));
  const retryBaseMs = boundedInteger(
    env, "INTELLIGENCE_PRODUCER_RETRY_BASE_MS", 60_000, 1_000, 300_000,
  );
  const retryMaxMs = boundedInteger(
    env, "INTELLIGENCE_PRODUCER_RETRY_MAX_MS", 900_000, 60_000, 86_400_000,
  );
  const dailyRpcBudget = boundedInteger(
    env, "INTELLIGENCE_PRODUCER_DAILY_RPC_BUDGET", Number.NaN, 1, 100_000,
  );
  const jobs = [];

  if (xEnabled) {
    if (!sources.includes("x")) throw new Error("x_producer_requires_x_delivery_source");
    assertFlags(env, [
      "X_INTELLIGENCE_OUTBOX_ENABLED",
      "X_INTELLIGENCE_TOKEN_LINKS_ENABLED",
      "X_INTELLIGENCE_MINT_VERIFY_ENABLED",
    ]);
    const limit = boundedInteger(env, "X_MINT_VERIFY_LIMIT", 20, 1, 50);
    const maxRpc = boundedInteger(env, "X_MINT_VERIFY_MAX_RPC", 20, 3, 30);
    jobs.push({
      name: "x-mint-verifier",
      source: "x",
      cwd: resolve(REPOSITORY_ROOT, "x-collector"),
      script: "scripts/verify-x-token-links.ts",
      sourceDatabaseUrl: requiredEnvironment(env, "X_SOURCE_DATABASE_URL"),
      rpcUrl,
      cursorBased: true,
      intervalMs: boundedInteger(env, "X_MINT_VERIFY_INTERVAL_MS", 900_000, 60_000, 86_400_000),
      limit,
      maxRpc,
      dailyRpcBudget,
      rpcReservation: maxRpc,
      timeoutMs: boundedInteger(env, "X_MINT_VERIFY_TIMEOUT_MS", 600_000, 30_000, 3_600_000),
      retryBaseMs,
      retryMaxMs,
      args: cursor => [
        "--execute", "--limit=" + limit, "--max-rpc=" + maxRpc,
        "--cursor=" + cursor,
      ],
    });
  }

  if (tgEnabled) {
    if (!sources.includes("tg")) throw new Error("tg_producer_requires_tg_delivery_source");
    assertFlags(env, [
      "TG_INTELLIGENCE_OUTBOX_ENABLED",
      "TG_INTELLIGENCE_TOKEN_LINKS_ENABLED",
    ]);
    const limit = boundedInteger(env, "TG_TOKEN_RESOLVER_LIMIT", 100, 1, 100);
    jobs.push({
      name: "tg-token-resolver",
      source: "tg",
      cwd: resolve(REPOSITORY_ROOT, "tg-collector"),
      script: "src/analytics/resolve-token-candidates.ts",
      sourceDatabaseUrl: requiredEnvironment(env, "TG_SOURCE_DATABASE_URL"),
      rpcUrl,
      cursorBased: false,
      intervalMs: boundedInteger(env, "TG_TOKEN_RESOLVER_INTERVAL_MS", 900_000, 300_000, 86_400_000),
      limit,
      dailyRpcBudget,
      rpcReservation: limit,
      timeoutMs: boundedInteger(env, "TG_TOKEN_RESOLVER_TIMEOUT_MS", 1_800_000, 30_000, 7_200_000),
      retryBaseMs,
      retryMaxMs,
      args: () => ["--scheduled", "--no-migrate", "--limit=" + limit],
    });
  }

  const minimumDailyReservation = jobs.reduce((total, job) => total + job.rpcReservation, 0);
  if (dailyRpcBudget < minimumDailyReservation) {
    throw new Error("daily_rpc_budget_below_one_batch_per_enabled_producer");
  }
  return jobs;
}

export function parseLastJsonObject(output) {
  if (typeof output !== "string") return null;
  const lines = output.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    const start = line.indexOf("{");
    if (start < 0) continue;
    try {
      const value = JSON.parse(line.slice(start));
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* Continue to the preceding line; child logs are never forwarded. */ }
  }
  return null;
}

function appendTail(current, chunk) {
  const next = current + chunk.toString("utf8");
  return next.length > MAX_CAPTURE_CHARS ? next.slice(-MAX_CAPTURE_CHARS) : next;
}

function producerChildEnvironment(job) {
  const inheritedKeys = [
    "PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE",
    "APPDATA", "LOCALAPPDATA", "NODE_ENV", "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "TZ", "LANG", "PGSSLMODE",
    "PGSSLROOTCERT", "PGSSLCERT", "PGSSLKEY", "PGCHANNELBINDING",
    "PGAPPNAME", "PGCONNECT_TIMEOUT",
  ];
  const childEnv = Object.fromEntries(inheritedKeys
    .filter(name => process.env[name] !== undefined)
    .map(name => [name, process.env[name]]));
  Object.assign(childEnv, {
    DATABASE_URL: job.sourceDatabaseUrl,
    ALCHEMY_SOLANA_RPC_URL: job.rpcUrl,
    // Prevent dotenv/config from loading package-local .env files into a child
    // process. All required values are passed explicitly below.
    DOTENV_CONFIG_QUIET: "true",
    DOTENV_CONFIG_PATH: resolve(job.cwd, "intelligence-scheduled-empty.env"),
  });
  if (job.source === "x") Object.assign(childEnv, {
    PG_POOL_MAX: "2",
    CONFIG_FILE: resolve(job.cwd, "config/intelligence-scheduled.json"),
    X_INTELLIGENCE_OUTBOX_ENABLED: "true",
    X_INTELLIGENCE_TOKEN_LINKS_ENABLED: "true",
    X_INTELLIGENCE_MINT_VERIFY_ENABLED: "true",
  });
  if (job.source === "tg") Object.assign(childEnv, {
    TG_TOKEN_RESOLVER_ENABLED: "true",
    TG_INTELLIGENCE_OUTBOX_ENABLED: "true",
    TG_INTELLIGENCE_TOKEN_LINKS_ENABLED: "true",
  });
  return childEnv;
}

export function runProducerCommand(job, cursor, signal, spawnImpl = nodeSpawn, options = {}) {
  if (signal?.aborted) return Promise.reject(new Error("producer_aborted"));
  const childEnv = producerChildEnvironment(job);
  const args = ["--import", "tsx", job.script, ...job.args(cursor)];
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    let stdout = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timeout;
    let killTimer;
    let closed = false;
    let terminating = false;

    const cleanup = () => {
      if (timeout) clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) rejectPromise(error);
      else resolvePromise(value);
    };
    const terminate = () => {
      if (!child || closed || terminating) return;
      terminating = true;
      try { child.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => {
        if (!closed) {
          try { child.kill("SIGKILL"); } catch {}
        }
      }, options.killGraceMs ?? KILL_GRACE_MS);
      killTimer.unref?.();
    };
    const onAbort = () => {
      aborted = true;
      terminate();
    };

    try {
      child = spawnImpl(process.execPath, args, {
        cwd: job.cwd,
        env: childEnv,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      finish(new Error("producer_spawn_failed"));
      return;
    }

    child.stdout?.on("data", chunk => { stdout = appendTail(stdout, chunk); });
    child.once("error", () => finish(new Error("producer_spawn_failed")));
    child.once("close", code => {
      closed = true;
      if (aborted || signal?.aborted) {
        finish(new Error("producer_aborted"));
        return;
      }
      if (timedOut) {
        finish(new Error("producer_timeout"));
        return;
      }
      if (code !== 0) {
        finish(new Error("producer_exit_nonzero"));
        return;
      }
      const result = parseLastJsonObject(stdout);
      if (!result) {
        finish(new Error("producer_result_invalid"));
        return;
      }
      finish(null, result);
    });

    timeout = setTimeout(() => {
      timedOut = true;
      terminate();
    }, job.timeoutMs);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function decimalCursor(value) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,24})$/.test(value)) {
    throw new Error("producer_result_invalid");
  }
  return value;
}

function greaterCursor(left, right) {
  const a = decimalCursor(left);
  const b = decimalCursor(right);
  return a.length !== b.length ? (a.length > b.length ? a : b) : (a >= b ? a : b);
}

function safeCounter(result, key) {
  const value = result[key];
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("producer_result_invalid");
  return value;
}

function normalizeProducerResult(job, result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("producer_result_invalid");
  }
  if (job.name === "x-mint-verifier") {
    if (result.mode !== "execute") throw new Error("producer_result_invalid");
    const nextCursor = decimalCursor(result.nextCursor);
    const metrics = {
      selected: safeCounter(result, "selected"),
      scanned: safeCounter(result, "scanned"),
      candidates: safeCounter(result, "candidates"),
      requests: safeCounter(result, "requests"),
      verified: safeCounter(result, "verified"),
      rejected: safeCounter(result, "rejected"),
      deferred: safeCounter(result, "deferred"),
      emitted: safeCounter(result, "emitted"),
      skipped: safeCounter(result, "skipped"),
      budgetHit: result.budgetHit === true,
      haltedReason: result.haltedReason === null ? null :
        (["rpc_deferred","source_write_failed","source_commit_uncertain"].includes(result.haltedReason)
          ? result.haltedReason : "unknown"),
    };
    return {
      cursor: nextCursor,
      partial: metrics.deferred > 0 || metrics.budgetHit || metrics.haltedReason !== null,
      metrics,
    };
  }
  if (job.name === "tg-token-resolver") {
    const metrics = {
      checked: safeCounter(result, "checked"),
      verified: safeCounter(result, "verified"),
      rejected: safeCounter(result, "rejected"),
      deferred: safeCounter(result, "deferred"),
    };
    return { cursor: null, partial: metrics.deferred > 0, metrics };
  }
  throw new Error("unknown_producer");
}

async function readProducerState(pool, job) {
  const result = await pool.query(
    "SELECT cursor, consecutive_failures FROM intelligence_producer_state WHERE producer_name=$1",
    [job.name],
  );
  const row = result.rows[0];
  return {
    cursor: decimalCursor(row?.cursor ?? "0"),
    consecutiveFailures: Number.isSafeInteger(row?.consecutive_failures)
      ? row.consecutive_failures : 0,
  };
}

async function reserveDailyRpcBudget(pool, job) {
  const result = await pool.query(
    "INSERT INTO intelligence_producer_rpc_budget " +
    "(usage_day,committed_requests,reserved_requests,updated_at) " +
    "SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date,0,$1,clock_timestamp() " +
    "WHERE $1 <= $2 " +
    "ON CONFLICT(usage_day) DO UPDATE SET " +
    "reserved_requests=intelligence_producer_rpc_budget.reserved_requests+EXCLUDED.reserved_requests, " +
    "updated_at=clock_timestamp() " +
    "WHERE intelligence_producer_rpc_budget.committed_requests + " +
    "intelligence_producer_rpc_budget.reserved_requests + EXCLUDED.reserved_requests <= $2 " +
    "RETURNING usage_day::text AS usage_day",
    [job.rpcReservation, job.dailyRpcBudget],
  );
  return result.rows[0] ? { day: result.rows[0].usage_day, amount: job.rpcReservation } : null;
}

async function settleDailyRpcBudget(pool, reservation, actualRequests) {
  if (!reservation) return;
  if (!Number.isSafeInteger(actualRequests) || actualRequests < 0 ||
      actualRequests > reservation.amount) {
    throw new Error("producer_result_invalid");
  }
  const result = await pool.query(
    "UPDATE intelligence_producer_rpc_budget SET " +
    "reserved_requests=reserved_requests-$2,committed_requests=committed_requests+$3, " +
    "updated_at=clock_timestamp() WHERE usage_day=$1 AND reserved_requests >= $2",
    [reservation.day, reservation.amount, actualRequests],
  );
  if (result.rowCount !== 1) throw new Error("producer_rpc_budget_ledger_invalid");
}

async function markProducerStarted(pool, job) {
  await pool.query(
    "INSERT INTO intelligence_producer_state " +
    "(producer_name,cursor,last_started_at,last_status,consecutive_failures,last_result,updated_at) " +
    "VALUES($1,'0',clock_timestamp(),'running',0,'{}'::jsonb,clock_timestamp()) " +
    "ON CONFLICT(producer_name) DO UPDATE SET last_started_at=clock_timestamp(), " +
    "last_status='running',last_error_code=NULL,updated_at=clock_timestamp()",
    [job.name],
  );
}

async function persistProducerOutcome(pool, job, { cursor, status, failures, errorCode, metrics }) {
  await pool.query(
    "INSERT INTO intelligence_producer_state " +
    "(producer_name,cursor,last_completed_at,last_status,consecutive_failures,last_error_code,last_result,updated_at) " +
    "VALUES($1,$2,clock_timestamp(),$3,$4,$5,$6::jsonb,clock_timestamp()) " +
    "ON CONFLICT(producer_name) DO UPDATE SET " +
    "cursor=CASE WHEN $7 THEN EXCLUDED.cursor ELSE intelligence_producer_state.cursor END, " +
    "last_completed_at=clock_timestamp(),last_status=EXCLUDED.last_status, " +
    "consecutive_failures=EXCLUDED.consecutive_failures,last_error_code=EXCLUDED.last_error_code, " +
    "last_result=EXCLUDED.last_result,updated_at=clock_timestamp()",
    [job.name, cursor, status, failures, errorCode, JSON.stringify(metrics), job.cursorBased],
  );
}

function classifyProducerError(error) {
  const code = error instanceof Error ? error.message : "";
  return [
    "producer_timeout", "producer_spawn_failed", "producer_exit_nonzero",
    "producer_result_invalid", "producer_aborted",
  ].includes(code) ? code : "producer_execution_failed";
}

export async function executeProducerCycle({
  pool, job, signal, execute = runProducerCommand, onReport = () => {},
}) {
  await markProducerStarted(pool, job);
  const previous = await readProducerState(pool, job);
  const cursor = previous.cursor;
  if (signal?.aborted) return { status: "stopped", cursor };

  const reservation = await reserveDailyRpcBudget(pool, job);
  if (!reservation) {
    await persistProducerOutcome(pool, job, {
      cursor, status: "paused_budget", failures: previous.consecutiveFailures,
      errorCode: "daily_rpc_budget_exhausted", metrics: {},
    });
    onReport({
      kind: "producer", producer: job.name, status: "paused_budget",
      consecutiveFailures: previous.consecutiveFailures,
      dailyRpcBudget: job.dailyRpcBudget,
    });
    return { status: "paused_budget", cursor, consecutiveFailures: previous.consecutiveFailures };
  }

  let normalized;
  try {
    const raw = await execute(job, cursor, signal);
    if (signal?.aborted) {
      // The child may have spent any portion of its reservation before it was stopped.
      await settleDailyRpcBudget(pool, reservation, reservation.amount);
      return { status: "stopped", cursor };
    }
    normalized = normalizeProducerResult(job, raw);
  } catch (error) {
    if (signal?.aborted) {
      await settleDailyRpcBudget(pool, reservation, reservation.amount);
      return { status: "stopped", cursor };
    }
    // A failed child may have issued requests before exiting; charge the full
    // reservation rather than guessing from incomplete stdout.
    await settleDailyRpcBudget(pool, reservation, reservation.amount);
    const failures = previous.consecutiveFailures + 1;
    const errorCode = classifyProducerError(error);
    await persistProducerOutcome(pool, job, {
      cursor, status: "failed", failures, errorCode, metrics: {},
    });
    onReport({
      kind: "producer", producer: job.name, status: "failed",
      consecutiveFailures: failures, code: errorCode,
      rpcRequests: reservation.amount,
    });
    return { status: "failed", cursor, consecutiveFailures: failures, errorCode };
  }

  const actualRequests = job.name === "x-mint-verifier"
    ? normalized.metrics.requests : normalized.metrics.checked;
  await settleDailyRpcBudget(pool, reservation, actualRequests);
  const nextCursor = job.cursorBased
    ? greaterCursor(cursor, normalized.cursor)
    : cursor;
  const status = normalized.partial ? "partial" : "succeeded";
  const failures = normalized.partial ? previous.consecutiveFailures + 1 : 0;
  const errorCode = normalized.partial ? "provider_or_budget_deferred" : null;
  await persistProducerOutcome(pool, job, {
    cursor: nextCursor, status, failures, errorCode, metrics: normalized.metrics,
  });
  onReport({
    kind: "producer", producer: job.name, status,
    consecutiveFailures: failures, rpcRequests: actualRequests,
    ...normalized.metrics,
    ...(job.cursorBased ? { cursor: nextCursor } : {}),
  });
  return { status, cursor: nextCursor, consecutiveFailures: failures };
}

async function waitForNextRun(ms, signal) {
  if (signal.aborted) return;
  try { await sleep(ms, undefined, { signal }); }
  catch (error) { if (!signal.aborted) throw error; }
}

export async function runProducerLoop(options) {
  const { job, signal } = options;
  while (!signal.aborted) {
    const result = await executeProducerCycle(options);
    if (result.status === "stopped" || signal.aborted) break;
    if (result.status === "succeeded" || result.status === "paused_budget") {
      await waitForNextRun(job.intervalMs, signal);
      continue;
    }
    const exponent = Math.min(Math.max(0, result.consecutiveFailures - 1), 8);
    const retryDelay = Math.min(job.retryMaxMs, job.retryBaseMs * (2 ** exponent));
    await waitForNextRun(Math.min(job.intervalMs, retryDelay), signal);
  }
  return { producer: job.name, stopped: true };
}

export async function runProducerScheduler({
  pool, signal, jobs, onReport = () => {}, execute = runProducerCommand,
}) {
  if (!Array.isArray(jobs) || jobs.length === 0) return { jobs: 0, stopped: true };
  const lockClient = await pool.connect();
  let locked = false;
  const localStop = new AbortController();
  const onStop = () => localStop.abort();
  try {
    const lock = await lockClient.query(
      "SELECT pg_try_advisory_lock($1::bigint) AS acquired", [PRODUCER_LOCK_KEY],
    );
    locked = lock.rows[0]?.acquired === true;
    if (!locked) throw new Error("producer_scheduler_already_running");
    if (signal.aborted) localStop.abort();
    else signal.addEventListener("abort", onStop, { once: true });

    const loops = jobs.map(job => runProducerLoop({
      pool, job, signal: localStop.signal, execute, onReport,
    }).catch(error => {
      localStop.abort();
      throw error;
    }));
    const settled = await Promise.allSettled(loops);
    const failures = settled.filter(item => item.status === "rejected");
    if (failures.length) throw new Error("producer_scheduler_state_failed");
    return { jobs: jobs.length, stopped: true };
  } finally {
    signal.removeEventListener("abort", onStop);
    localStop.abort();
    if (locked) {
      await lockClient.query(
        "SELECT pg_advisory_unlock($1::bigint)", [PRODUCER_LOCK_KEY],
      ).catch(() => {});
    }
    lockClient.release();
  }
}
