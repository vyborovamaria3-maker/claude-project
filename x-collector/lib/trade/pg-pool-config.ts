export type PgPoolOptions = {
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
  application_name: string;
  statement_timeout: number;
};

function boundedInteger(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${key} must be an integer between ${min} and ${max}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/** Bounded PostgreSQL pool budget for a single X Collector process. */
export function createPgPoolOptions(env: NodeJS.ProcessEnv = process.env): PgPoolOptions {
  const workerId = env.WORKER_ID?.trim() || "collector";
  return {
    max: boundedInteger(env, "PG_POOL_MAX", 20, 1, 50),
    idleTimeoutMillis: boundedInteger(env, "PG_POOL_IDLE_TIMEOUT_MS", 30_000, 1_000, 300_000),
    connectionTimeoutMillis: boundedInteger(env, "PG_POOL_CONNECTION_TIMEOUT_MS", 5_000, 1_000, 30_000),
    application_name: workerId.slice(0, 63),
    statement_timeout: boundedInteger(env, "PG_STATEMENT_TIMEOUT_MS", 60_000, 1_000, 300_000),
  };
}
