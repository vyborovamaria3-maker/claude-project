export class ReadThroughCache<K, V> {
  constructor(now?: () => number);
  get(key: K, ttlMs: number, load: () => V | Promise<V>): Promise<V>;
}
