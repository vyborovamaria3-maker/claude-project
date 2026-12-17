// Process-local cache for shared, non-user-specific reads only.
// Callers must bound the key space. TTL starts when the load completes.
export class ReadThroughCache {
  #values = new Map();
  #pending = new Map();
  #now;

  constructor(now = Date.now) {
    this.#now = now;
  }

  get(key, ttlMs, load) {
    const cached = this.#values.get(key);
    if (cached && this.#now() < cached.expiresAt) {
      return Promise.resolve(cached.value);
    }
    this.#values.delete(key);
    const existing = this.#pending.get(key);
    if (existing) return existing;

    // Defer loader execution so synchronous throws also clear the pending entry.
    const pending = Promise.resolve().then(load).then((value) => {
      if (ttlMs > 0) this.#values.set(key, { value, expiresAt: this.#now() + ttlMs });
      return value;
    }).finally(() => {
      this.#pending.delete(key);
    });
    this.#pending.set(key, pending);
    return pending;
  }
}
