export function createAsyncTtlCache<T>(ttlMs: number, now: () => number = Date.now) {
  if (!Number.isFinite(ttlMs) || ttlMs < 1) throw new RangeError("ttlMs must be positive");
  let value: T | undefined;
  let expiresAt = 0;
  let pending: Promise<T> | null = null;
  return {
    async get(load: () => Promise<T>): Promise<T> {
      if (value !== undefined && now() < expiresAt) return value;
      if (pending) return pending;
      const request = Promise.resolve().then(load);
      pending = request;
      try {
        const loaded = await request;
        value = loaded;
        expiresAt = now() + ttlMs;
        return loaded;
      } finally {
        if (pending === request) pending = null;
      }
    },
    clear() {
      value = undefined;
      expiresAt = 0;
      pending = null;
    }
  };
}
