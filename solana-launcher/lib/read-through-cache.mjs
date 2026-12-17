// Process-local cache for shared, non-user-specific reads only.
// TTL starts when the load completes. Bound arbitrary-key callers explicitly.
export class ReadCacheBusyError extends Error {}
export class ReadThroughCache {
  #values = new Map();
  #pending = new Map();
  #now;
  #maxEntries;
  #maxPending;

  constructor(now = Date.now, { maxEntries = Infinity, maxPending = Infinity } = {}) {
    this.#now = now;
    this.#maxEntries = maxEntries;
    this.#maxPending = maxPending;
  }

  get(key, ttlMs, load) {
    const cached = this.#values.get(key);
    if (cached && this.#now() < cached.expiresAt) {
      this.#values.delete(key);
      this.#values.set(key, cached);
      return Promise.resolve(cached.value);
    }
    this.#values.delete(key);
    const existing = this.#pending.get(key);
    if (existing) return existing;
    if (this.#pending.size >= this.#maxPending) {
      return Promise.reject(new ReadCacheBusyError("Too many concurrent cache loads"));
    }

    // Defer loader execution so synchronous throws also clear the pending entry.
    const pending = Promise.resolve().then(load).then((value) => {
      if (ttlMs > 0 && this.#maxEntries > 0) {
        this.#values.set(key, { value, expiresAt: this.#now() + ttlMs });
        while (this.#values.size > this.#maxEntries) {
          this.#values.delete(this.#values.keys().next().value);
        }
      }
      return value;
    }).finally(() => {
      this.#pending.delete(key);
    });
    this.#pending.set(key, pending);
    return pending;
  }
}
