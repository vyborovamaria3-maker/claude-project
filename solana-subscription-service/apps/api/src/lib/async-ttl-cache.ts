export function createAsyncTtlCache<T>(ttlMs: number, now: () => number = Date.now) {
  if (!Number.isFinite(ttlMs) || ttlMs < 1) throw new RangeError("ttlMs must be positive");
  let value: T | undefined;
  let expiresAt = 0;
  let pending: Promise<T> | null = null;
  let generation = 0;
  return {
    async get(load: () => Promise<T>): Promise<T> {
      if (value !== undefined && now() < expiresAt) return value;
      if (pending) return pending;
      const requestGeneration = generation;
      const request = Promise.resolve().then(load);
      pending = request;
      try {
        const loaded = await request;
        // clear() invalidates work already in flight; it must not repopulate
        // the cache with a response started before the invalidation.
        if (generation === requestGeneration) {
          value = loaded;
          expiresAt = now() + ttlMs;
        }
        return loaded;
      } finally {
        if (pending === request) pending = null;
      }
    },
    clear() {
      generation++;
      value = undefined;
      expiresAt = 0;
      pending = null;
    }
  };
}
