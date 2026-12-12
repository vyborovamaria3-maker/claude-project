import assert from "node:assert/strict";
import test from "node:test";
import { normalizeXActionsProfile, normalizeXActionsTweet } from "../src/xactions/normalize";
import {TweetSchema} from '../lib/trade/schemas';
import { runCursorPages, HttpNoProgressError, type PageCommit } from "../src/xactions/pagination";
import { toCollectorError, XActionsAccessDeniedError, XActionsAmbiguousForbiddenError } from "../src/xactions/errors";
import { HttpAccountLeaseError, HttpAccountQuotaError } from "../src/xactions/account-http-quota";
import { taskFailure } from "../lib/trade/task-errors";
import { CollectorHttpError } from "../lib/trade/task-errors";
import { createSocks5Fetch, socksProxyUrl, decodeResponseBody } from "../src/xactions/transport";
import { gzipSync, deflateSync, brotliCompressSync } from "node:zlib";

const tweetId = "1878727153048777016";

test("XActions tweet normalization preserves IDs and does not invent missing metrics", () => {
  const item = normalizeXActionsTweet({
    id: tweetId, text: "hello", createdAt: "2026-10-12T12:00:00.000Z",
    author: { id: "9007199254740993", username: "NASA", name: "NASA", verified: true },
    metrics: { views: 0, likes: 20, retweets: 0, replies: 3 },
    urls: [{ url: "https://t.co/test", expandedUrl: "https://example.com/" }],
    mentions: [{ username: "NASA" }], hashtags: ["space"],
    inReplyTo:{tweetId:'9007199254740994'},quotedTweet:{id:'9007199254740995'},
    media: [{ type: "animated_gif", url: "https://pbs.twimg.com/a.jpg", videoUrl: "https://video.twimg.com/a.mp4" }],
  }, 1234);
  assert.equal(item.id, tweetId);
  assert.equal(item.authorHandle, "NASA");
  assert.equal(item.authorId, "9007199254740993", "author IDs above Number.MAX_SAFE_INTEGER stay strings");
  assert.equal(item.views, null);
  assert.equal(item.likes, 20);
  assert.equal(item.retweets, null);
  assert.equal(item.replies, 3);
  assert.equal(item.observedAt, 1234);
  assert.equal(item.replyToPostId,'9007199254740994');
  assert.equal(item.quotedPostId,'9007199254740995');
  assert.equal(TweetSchema.parse(item).replyToPostId,'9007199254740994');
  assert.equal(TweetSchema.parse({...item,repostedPostId:"9007199254740996"}).repostedPostId,"9007199254740996");
  assert.equal(TweetSchema.parse(item).quotedPostId,'9007199254740995');
  assert.deepEqual(item.links, ["https://example.com/"]);
  assert.deepEqual(item.media, [{ type: "video", url: "https://video.twimg.com/a.mp4" }]);
});

test("XActions profile normalization is conservative about unknown counters", () => {
  const p = normalizeXActionsProfile({ username: "NASA", name: "NASA", followers: 100, following: 0, tweets: 0 });
  assert.equal(p.handle, "NASA");
  assert.equal(p.followers, 100);
  assert.equal(p.following, null);
  assert.equal(p.postsCount, null);
  assert.equal(p.joinedAt, null);
  assert.throws(() => normalizeXActionsProfile({ username: "invalid/profile" }), /invalid author handle/);
});

test("cursor runner resumes from the saved cursor and commits each complete page", async () => {
  const requests: Array<string | null> = [];
  const committed: Array<PageCommit<string>> = [];
  const result = await runCursorPages(async cursor => {
    requests.push(cursor);
    return cursor === "saved" ? { items: ["a"], nextCursor: "next" } : { items: ["b"], nextCursor: null };
  }, async page => { committed.push(page); }, { initialCursor: "saved", maxPages: 5 });
  assert.deepEqual(requests, ["saved", "next"]);
  assert.deepEqual(committed.map(c => [c.pageNumber, c.nextCursor, c.completed]), [[1, "next", false], [2, null, true]]);
  assert.equal(result.itemsCommitted, 2);
  assert.equal(result.completed, true);
});

test("failed page persistence never advances in-memory cursor or fetches following page", async () => {
  const requests: Array<string | null> = [];
  await assert.rejects(runCursorPages(async cursor => {
    requests.push(cursor);
    return { items: ["one"], nextCursor: "new" };
  }, async () => { throw new Error("transaction rollback"); }, { initialCursor: "old", maxPages: 3 }), /transaction rollback/);
  assert.deepEqual(requests, ["old"]);
});

test("cursor runner rejects a non-advancing cursor", async () => {
  let writes = 0;
  await assert.rejects(runCursorPages(async () => ({ items: ["dup"], nextCursor: "same" }),
    async () => { writes++; }, { initialCursor: "same", maxPages: 3 }), /did not advance/);
  assert.equal(writes, 0);
});

test("XActions HTTP rate-limit errors use the collector's existing classifier", () => {
  const raw = Object.assign(new Error("rate limited"), { name: "RateLimitError", resetAt: Date.now() + 3000 });
  const mapped = toCollectorError(raw);
  assert.ok(mapped instanceof CollectorHttpError);
  assert.equal(mapped.status, 429);
  assert.ok(mapped.retryAfterMs > 0);
});

test("GraphQL rate limit with an unusual transport status is still rate limited", () => {
  const raw = Object.assign(new Error("GraphQL account limit"), {
    name: "RateLimitError", status: 403, resetAt: Date.now() + 40_000,
  });
  const mapped = toCollectorError(raw);
  assert.ok(mapped instanceof CollectorHttpError);
  assert.equal(mapped.status, 429);
  assert.ok(mapped.retryAfterMs >= 30_000);
});

test("XActions HTTP 403 without challenge never marks a healthy account captcha", () => {
  const error = Object.assign(new Error("Authentication failed (403)"), { name: "AuthError", status: 403 });
  const converted = toCollectorError(error);
  assert.ok(converted instanceof XActionsAmbiguousForbiddenError);
  assert.equal(taskFailure(converted).code, "ACCESS_UNVERIFIED");
  assert.equal(taskFailure(converted).permanent, false);
  assert.ok(taskFailure(converted).retryAfterMs >= 120_000);
  const clearlyDenied = toCollectorError(Object.assign(new Error("protected account"), { status: 403 }));
  assert.ok(clearlyDenied instanceof XActionsAccessDeniedError);
  assert.equal(taskFailure(clearlyDenied).permanent, true);
  const challenged = toCollectorError(Object.assign(new Error("captcha challenge required"), {status:403}));
  assert.ok(challenged instanceof CollectorHttpError);
  assert.equal(taskFailure(challenged).code, "ACCESS_REQUIRED");
});

test("SOCKS5 proxy is mandatory; credentials are encoded and never echoed", () => {
  const url = socksProxyUrl({ server: "socks5://127.0.0.1:9050", username: "test@user", password: "pass#word" });
  assert.equal(url.username, "test%40user");
  assert.equal(url.password, "pass%23word");
  assert.throws(() => createSocks5Fetch({ server: "http://127.0.0.1:8080" }), /explicit SOCKS5/);
  assert.equal(typeof createSocks5Fetch({ server: "socks5://127.0.0.1:9050" }), "function");
});

test("cursor item target waits for real pages rather than assuming 20 posts per page", async () => {
  const cursors: Array<string | null> = [];
  const result = await runCursorPages(async cursor => {
    cursors.push(cursor);
    const index = cursors.length;
    return { items: [`post-${index}`], nextCursor: `cursor-${index}` };
  }, async () => {}, { maxPages: 15, stopAfterItems: 3 });
  assert.deepEqual(cursors, [null, "cursor-1", "cursor-2"]);
  assert.equal(result.itemsCommitted, 3);
  assert.equal(result.nextCursor, "cursor-3");
  assert.equal(result.completed, false);
  assert.equal(result.pagesCommitted, 3);
});

test("cursor resume includes previously committed item count", async () => {
  let writes = 0;
  const result = await runCursorPages(async cursor => {
    assert.equal(cursor, "saved-cursor");
    return { items: ["new-1", "new-2"], nextCursor: "new-cursor" };
  }, async () => { writes++; }, {
    initialCursor: "saved-cursor", itemsCommittedBefore: 3,
    stopAfterItems: 5, maxPages: 50,
  });
  assert.equal(writes, 1);
  assert.equal(result.itemsCommitted, 5);
  assert.equal(result.pagesCommitted, 1);
  assert.equal(result.nextCursor, "new-cursor");
});

test("page budget exhaustion is distinguishable from real end of HTTP timeline", async () => {
  const result = await runCursorPages(async () => ({
    items: [], nextCursor: "still-more",
  }), async () => {}, { maxPages: 1, stopAfterItems: 30 });
  assert.equal(result.completed, false);
  assert.equal(result.itemsCommitted, 0);
  assert.equal(result.nextCursor, "still-more");
});

test("repeated HTTP entries do not satisfy the target of unique persisted tweets", async () => {
  const pages = [
    { items: ["a", "a"], nextCursor: "p2" },
    { items: ["a", "b"], nextCursor: "p3" },
    { items: ["b", "c"], nextCursor: "p4" },
  ];
  const stored = new Set<string>();
  let fetched = 0;
  const result = await runCursorPages(async () => pages[fetched++], async page => {
    let inserted = 0;
    for (const id of page.items) if (!stored.has(id)) {
      stored.add(id);
      inserted++;
    }
    return inserted;
  }, { maxPages: 10, stopAfterItems: 3 });
  assert.equal(fetched, 3);
  assert.equal(result.itemsCommitted, 3);
  assert.equal(result.pagesCommitted, 3);
  assert.equal(result.nextCursor, "p4");
  assert.deepEqual([...stored], ["a", "b", "c"]);
});

test("the cursor runner rejects an impossible persisted unique count", async () => {
  await assert.rejects(runCursorPages(
    async () => ({ items: ["a"], nextCursor: "next" }),
    async () => 2,
    { maxPages: 1, stopAfterItems: 1 },
  ), /invalid unique page commit count/);
});

test("HTTP decompression is bounded for gzip, deflate and Brotli zip bombs", () => {
  const inflated = Buffer.alloc(128 * 1024, "x");
  for (const [encoding, compressed] of [
    ["gzip", gzipSync(inflated)],
    ["deflate", deflateSync(inflated)],
    ["br", brotliCompressSync(inflated)],
  ] as const) {
    assert.ok(compressed.length < 4 * 1024);
    assert.throws(() => decodeResponseBody(compressed, encoding, 4096));
    assert.equal(decodeResponseBody(compressed, encoding, 256 * 1024).byteLength, inflated.byteLength);
  }
  assert.throws(() => decodeResponseBody(Buffer.from("a"), "unknown", 4096), /encoding/);
  assert.throws(() => decodeResponseBody(Buffer.alloc(5), "identity", 4), /size limit/);
});

test("HTTP pagination halts after repeated cursor-only pages with no new records", async () => {
  let pages = 0;
  const committed: string[] = [];
  await assert.rejects(runCursorPages(async () => ({
    items: ["duplicate"], nextCursor: `opaque-${++pages}`,
  }), async page => {
    committed.push(page.nextCursor!);
    return 0;
  }, { maxPages: 50, maxPagesWithoutNewItems: 3, stopAfterItems: 10 }),
  (error: unknown) => error instanceof HttpNoProgressError && error.pageCount === 3);
  assert.equal(pages, 3);
  assert.deepEqual(committed, ["opaque-1", "opaque-2", "opaque-3"]);
});

test("XActions NetworkError wrappers retain quota and lease classification", () => {
  const quota = Object.assign(new Error("XACTIONS_QUOTA_EXHAUSTED"), {name:"NetworkError"});
  const lease = Object.assign(new Error("XACTIONS_ACCOUNT_LEASE_LOST"), {name:"NetworkError"});
  assert.ok(toCollectorError(quota) instanceof HttpAccountQuotaError);
  assert.ok(toCollectorError(lease) instanceof HttpAccountLeaseError);
});
