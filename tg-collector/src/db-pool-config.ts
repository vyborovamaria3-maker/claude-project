export type PgPoolOptions = {
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
};

function boundedInteger(env: NodeJS.ProcessEnv, key: string, fallback: number, minimum: number, maximum: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${key} must be an integer between ${minimum} and ${maximum}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${key} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

/** Bounded, environment-configurable PostgreSQL pool settings for one collector process. */
export function createPgPoolOptions(env: NodeJS.ProcessEnv = process.env): PgPoolOptions {
  return {
    max: boundedInteger(env, "TG_DB_POOL_MAX", 4, 1, 20),
    connectionTimeoutMillis: boundedInteger(env, "TG_DB_CONNECTION_TIMEOUT_MS", 5000, 1000, 30000),
    idleTimeoutMillis: boundedInteger(env, "TG_DB_IDLE_TIMEOUT_MS", 30000, 1000, 300000),
  };
}
