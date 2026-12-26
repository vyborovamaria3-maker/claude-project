import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "./react-query";

beforeEach(() => {
  vi.stubGlobal("window", {});
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("QueryClient lifecycle", () => {
  it("evicts an unused entry after gcTime and cancels eviction on subscribe", () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const key = ["test"];
    const unsubscribe = client.subscribe(key, () => {}, undefined, 100);
    client.setQueryData(key, 1);
    unsubscribe();
    vi.advanceTimersByTime(50);
    const again = client.subscribe(key, () => {}, undefined, 100);
    vi.advanceTimersByTime(100);
    expect(client.getQueryData(key)).toBe(1);
    again();
    vi.advanceTimersByTime(100);
    expect(client.getQueryData(key)).toBeUndefined();
  });

  it("deduplicates requests and recovers from synchronous loader errors", async () => {
    const client = new QueryClient();
    const key = ["test"];
    const loader = vi.fn(async () => 1);
    expect(await Promise.all([client.fetchQuery(key, loader), client.fetchQuery(key, loader)])).toEqual([1, 1]);
    expect(loader).toHaveBeenCalledTimes(1);
    await expect(client.fetchQuery(key, () => { throw Error("failed"); })).rejects.toThrow("failed");
    expect(await client.fetchQuery(key, async () => 2)).toBe(2);
  });

  it("does not overwrite a newer explicit value with an older response", async () => {
    const client = new QueryClient();
    const key = ["test"];
    let finish!: (value: number) => void;
    const pending = client.fetchQuery(key, () => new Promise<number>((resolve) => { finish = resolve; }));
    await Promise.resolve();
    client.setQueryData(key, 2);
    finish(1);
    await pending;
    expect(client.getQueryData(key)).toBe(2);
  });

  it("does not evict an in-flight request after its final subscriber leaves", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const key = ["test"];
    const unsubscribe = client.subscribe(key, () => {}, undefined, 10);
    let finish!: (value: number) => void;
    const pending = client.fetchQuery(key, () => new Promise<number>((resolve) => { finish = resolve; }));
    await Promise.resolve();
    unsubscribe();
    vi.advanceTimersByTime(100);
    finish(3);
    await pending;
    expect(client.getQueryData(key)).toBe(3);
    vi.advanceTimersByTime(10);
    expect(client.getQueryData(key)).toBeUndefined();
  });
});

describe("QueryClient invalidation", () => {
  it("keeps invalidated data stale when an older request completes", async () => {
    const client = new QueryClient();
    const key = ["market", "1h"];
    client.setQueryData(key, 1);
    let finish!: (value: number) => void;
    const pending = client.fetchQuery(key, () => new Promise<number>(resolve => { finish = resolve; }));
    await Promise.resolve();
    await client.invalidateQueries({ queryKey: key });
    finish(2);
    await pending;
    expect(client.getQueryData(key)).toBe(1);
    expect(client.getSnapshot(key).updatedAt).toBe(0);
  });

  it("allows a new request after invalidation without cross-key contamination", async () => {
    const client = new QueryClient();
    const key = ["market", "1h"];
    const otherKey = ["market", "30d"];
    let finish!: (value: number) => void;
    const pending = client.fetchQuery(key, () => new Promise<number>(resolve => { finish = resolve; }));
    await Promise.resolve();
    await client.invalidateQueries({ queryKey: key });
    expect(await client.fetchQuery(key, async () => 3)).toBe(3);
    expect(await client.fetchQuery(otherKey, async () => 4)).toBe(4);
    finish(2);
    await pending;
    expect(client.getQueryData(key)).toBe(3);
    expect(client.getQueryData(otherKey)).toBe(4);
  });
});


describe("source-aware query freshness", () => {
  it("does not mark an old server snapshot or a synthetic fallback as newly fetched", async () => {
    const client = new QueryClient();
    const key = ["market", "1h"];
    vi.setSystemTime(100_000);
    const getDataUpdatedAt = (data: { updatedAt: number; fallback: boolean }) =>
      data.fallback ? 0 : data.updatedAt;
    await client.fetchQuery(key, async () => ({ updatedAt: 10_000, fallback: false }), getDataUpdatedAt);
    expect(client.getSnapshot(key).updatedAt).toBe(10_000);
    await client.fetchQuery(key, async () => ({ updatedAt: 100_000, fallback: true }), getDataUpdatedAt);
    expect(client.getSnapshot(key).updatedAt).toBe(0);
    expect(client.getQueryData(key)).toEqual({ updatedAt: 100_000, fallback: true });
    await client.fetchQuery(key, async () => ({ updatedAt: 200_000, fallback: false }), getDataUpdatedAt);
    expect(client.getSnapshot(key).updatedAt).toBe(100_000);
  });
});
