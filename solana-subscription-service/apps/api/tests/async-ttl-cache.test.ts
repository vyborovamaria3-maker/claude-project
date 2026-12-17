import { describe, expect, it } from "vitest";
import { createAsyncTtlCache } from "../src/lib/async-ttl-cache";

describe("async TTL cache", () => {
  it("coalesces concurrent loads and expires values after TTL", async () => {
    let now = 0;
    let calls = 0;
    let finish!: (value: string[]) => void;
    const cache = createAsyncTtlCache<string[]>(100, () => now);
    const load = () => {
      calls++;
      return new Promise<string[]>((resolve) => { finish = resolve; });
    };
    const first = cache.get(load);
    const second = cache.get(load);
    await Promise.resolve();
    expect(calls).toBe(1);
    finish(["basic"]);
    expect(await Promise.all([first, second])).toEqual([["basic"], ["basic"]]);
    now = 99;
    expect(await cache.get(async () => ["wrong"])).toEqual(["basic"]);
    now = 100;
    expect(await cache.get(async () => ["pro"])).toEqual(["pro"]);
  });

  it("does not cache rejected loads and allows retry", async () => {
    const cache = createAsyncTtlCache<string>(100);
    await expect(cache.get(async () => { throw new Error("db unavailable"); })).rejects.toThrow("db unavailable");
    expect(await cache.get(async () => "recovered")).toBe("recovered");
  });
});

  it("does not allow an invalidated in-flight load to repopulate the cache", async () => {
    const cache = createAsyncTtlCache<string>(100);
    let finish!: (value: string) => void;
    const stale = cache.get(() => new Promise<string>((resolve) => { finish = resolve; }));
    await Promise.resolve();
    cache.clear();
    expect(await cache.get(async () => "fresh")).toBe("fresh");
    finish("stale");
    expect(await stale).toBe("stale");
    expect(await cache.get(async () => "wrong")).toBe("fresh");
  });
