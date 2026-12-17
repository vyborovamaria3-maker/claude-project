import assert from "node:assert/strict";
import { test } from "node:test";
import { ReadThroughCache } from "../lib/read-through-cache.mjs";

test("concurrent same-key reads share one load; TTL starts on completion", async () => {
  let now = 0;
  let calls = 0;
  let finish;
  const cache = new ReadThroughCache(() => now);
  const load = () => {
    calls++;
    return new Promise((resolve) => { finish = resolve; });
  };
  const requests = Array.from({ length: 20 }, () => cache.get("30d", 100, load));
  await Promise.resolve();
  assert.equal(calls, 1);
  now = 200;
  finish("snapshot");
  assert.deepEqual(await Promise.all(requests), Array(20).fill("snapshot"));
  now = 299;
  assert.equal(await cache.get("30d", 100, () => { throw Error("not expired"); }), "snapshot");
  now = 300;
  assert.equal(await cache.get("30d", 100, () => "new snapshot"), "new snapshot");
});

test("periods/languages are isolated and rejected loads can retry", async () => {
  const cache = new ReadThroughCache();
  const a = cache.get("ru", 1000, () => { throw Error("upstream"); });
  const b = cache.get("en", 1000, async () => "english");
  await assert.rejects(a, /upstream/);
  assert.equal(await b, "english");
  assert.equal(await cache.get("ru", 1000, () => "russian"), "russian");
  assert.equal(await cache.get("en", 1000, () => "wrong"), "english");
});

test("zero TTL shares only in-flight work and does not retain price values", async () => {
  const cache = new ReadThroughCache();
  let calls = 0;
  const load = async () => ++calls;
  assert.deepEqual(await Promise.all([cache.get("sol", 0, load), cache.get("sol", 0, load)]), [1, 1]);
  assert.equal(await cache.get("sol", 0, load), 2);
});

test("arbitrary-key cache bounds entries and concurrent work without rejecting shared reads", async () => {
  const cache = new ReadThroughCache(() => 0, { maxEntries: 2, maxPending: 1 });
  let finish;
  const first = cache.get("a", 100, () => new Promise(resolve => { finish = resolve; }));
  const shared = cache.get("a", 100, () => { throw Error("duplicate"); });
  await assert.rejects(cache.get("b", 100, () => 2), /Too many concurrent/);
  finish(1);
  assert.deepEqual(await Promise.all([first, shared]), [1, 1]);
  await cache.get("b", 100, () => 2);
  assert.equal(await cache.get("a", 100, () => 99), 1);
  await cache.get("c", 100, () => 3);
  assert.equal(await cache.get("b", 100, () => 22), 22);
});
