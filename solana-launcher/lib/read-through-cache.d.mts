export class ReadCacheBusyError extends Error {}
export class ReadThroughCache<K, V> {
  constructor(now?: () => number, options?: { maxEntries?: number; maxPending?: number });
  get(key: K, ttlMs: number, load: () => V | Promise<V>): Promise<V>;
}
