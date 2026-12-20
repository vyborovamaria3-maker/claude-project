import IORedis from "ioredis";
import { env } from "../config/env";

export const redis = new IORedis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  connectTimeout: 5_000,
  keepAlive: 10_000,
  enableReadyCheck: true,
  connectionName: "solsub-api",
  retryStrategy: (attempt) => Math.min(attempt * 250, 2_000)
});
