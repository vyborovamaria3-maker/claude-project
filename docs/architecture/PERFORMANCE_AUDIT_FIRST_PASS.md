# Performance audit — first pass

Scope: POTAPoff monorepo, main at 280f7e88041f02ef09f637453f62006182d3dbbe. Static findings only; no production timings or DB plans have been collected.

## Changes in this branch

- Admin database explorer: reuse overview source summary instead of a duplicate API request; table selection, search and pagination refresh only the explorer; keep explicit page refresh and source changes as full dashboard refreshes.
- Admin source summary and table list: batch PostgreSQL catalog estimates per source rather than one query per table. SQLite semantics unchanged.
- Global search and relation graph: omit unused exact pagination counts. The public table endpoint still returns its original totals and masking.
- Reuse number formatters in admin table rendering.
- Add targeted query-count and pagination/masking regression tests.

## Remaining audit sequence

1. Measure cold/warm navigation and data-ready times by route; record HTTP request count, payload size, p50/p95/p99, errors and browser main-thread time. Use disposable fixtures, not production data.
2. Admin: measure domain exact counts, inventory, preview fan-out and source health; split initial data from secondary sections, add bounded concurrency where justified, and retain explicit freshness/errors.
3. Solana Launcher: profile market overview, dashboard, trade, wallets, X/Telegram Intelligence and launcher tabs; inspect custom query client, route bundles, polling, WebSocket cleanup and deduplication. Never cache trading actions or auth across users.
4. X/TG collectors and Node/Python Intelligence: inspect queue lag, query plans, pagination, pool waits, external latency and producer/consumer isolation. Preserve source ownership, outbox atomicity, and provenance.
5. Subscription API/web and Telegram miniapp: profile auth, plan reads, subscription and wallet flows; keep payments and entitlement reads correct. Review memecoin-intelligence separately.
6. For PostgreSQL use EXPLAIN (ANALYZE, BUFFERS) only on safe fixtures; for SQLite use EXPLAIN QUERY PLAN. Add indexes only after demonstrating a bottleneck and checking migration/rollback cost. No live RPC, credentials, migrations or deployment for this audit.
7. Run applicable unit/integration/browser tests and compare before/after under identical data and load. Provisional targets: warm navigation <= 200 ms, simple read API p95 <= 300 ms, indexed DB queries p95 <= 50 ms; revise using baseline and workload. Do not equate fewer queries with a measured latency improvement.

## Second pass — market overview and X trends

- Market Overview: concurrent cache misses for the same timeframe now share one load; TTL and source/fallback labels remain unchanged. The SQLite availability check uses a single-row probe instead of a whole-table count. The SOL price is fetched only if a real provider needs it, shared by overlapping requests, and not fetched twice on SQLite-to-Bitquery fallback. Bitquery price and data requests start in parallel; the wallet-series lookup is indexed in memory.
- X trends: coalesce concurrent loads; normalize language keys to the two actual supported behaviors (Russian translation or unchanged English). Existing five-minute TTL and HTTP response contract stay intact.
- Market page: abort outdated requests on period changes/unmount, prevent the previous period from appearing under the new period label, and reuse recently loaded periods for 30 seconds in the mounted page only. No shared user/session/trade cache.
- Added deterministic cache concurrency, expiry, failure recovery and zero-TTL tests to the normal analysis test command. Live performance, browser and integration tests remain separate verification gates.

## Third pass — query lifecycle and Telegram overview

- Implemented inactive query eviction using gcTime, cancellation of eviction on resubscription, in-flight deduplication even during notifications, synchronous error recovery, and protection against old responses overwriting newer explicit cache values. A key change no longer displays another key's snapshot. Existing authenticated Apify and X Collector mount refresh policy is intentionally preserved; their persistent seed cache does not expose a trustworthy query freshness timestamp to this client.
- Telegram Intelligence renders each of four independent reads as it finishes; failed sections show an unavailable state instead of hiding successful results. Superseded overview reads are aborted and a manual refresh is available. No change to write actions or authorization.
- Added four query-client regression tests to the normal analysis test command. Actual browser latency and latest CI remain unverified.

## Fourth pass — live trade polling and connection lifecycle

- Token trades API: share concurrent requests for the same validated mint/limit, retain the existing 250 ms TTL, cap cached keys at 512 and in-flight unique keys at 64 per process, and apply an 8-second upstream deadline. Provider failure now returns an explicit 502 rather than a misleading successful empty trade list; overload returns 503 with Retry-After. Both known clients check HTTP status. No order placement or financial state is cached.
- Trade stream keeps the healthy 250 ms cadence but backs off on errors up to 30 seconds; aborts requests after 10 seconds or final unsubscribe, and prevents delayed cleanup from deleting a replacement poll. Chart OHLCV requests do not overlap and are aborted on mint/timeframe change. Both WebSocket hooks ignore obsolete connections and detach handlers before closing so old sockets cannot reopen or mutate new sessions.
- Added bounded-cache regression; moved query-client lifecycle tests to Node with a simulated window so jsdom is not required. Real browser/network and load benchmarks still pending; capacity values are provisional per-process defaults.

## Fifth pass — SQLite overview aggregates

- Market trade statistics combine three queries into one conditional aggregate with deduplicated historical migration membership. Retains the old semantics for null mints, distinct traders, historical migration membership and empty windows. The remaining launch/migration, wallet and market-cap queries are unchanged.
- Twitter social totals combine twelve separate count queries into a single conditional aggregate. Top contracts, recent discoveries and chart series are unchanged. This reduces SQL statement count for these two functions from 22 to 9, not a measured latency claim. Conditional aggregation may change index selection; benchmark against representative datasets before deployment.
- Added fixture regressions covering duplicate migration events, nulls, historical membership, empty windows, duplicate social contracts and timestamp boundaries. No new indexes or database migrations in this pass.

## Sixth pass — wallet analytics read path

- Default PnL/ROI and other non-token-derived sorts no longer aggregate all wallet_token_stats before pagination. The existing page-only enrichment still supplies the same displayed token statistics. Token-derived sorting retains its full rollup to preserve ranking semantics. Added deterministic wallet address tie-breaker for stable pagination.
- Parsed-token trade aggregation restricts both UNION ALL branches to the selected 100 token rows before aggregation while preserving the authoritative-fill anti-join and duplicate semantics.
- Existing revision guards, page limits, rate limits, response fields and read-only access remain intact. Added regression assertions for three sort modes and EXPLAIN QUERY PLAN checking that default sorting avoids the global token rollup. No production query plan or latency measurements yet.

## Seventh pass — infrastructure connection budgets

- FastAPI SQLAlchemy uses a bounded configurable PostgreSQL pool (10 base connections + 10 overflow), 30-second checkout timeout, 30-minute recycle, LIFO reuse and pre-ping. SQLite keeps its dialect-appropriate pool and receives a 30-second busy timeout; QueuePool-only settings are not passed.
- FastAPI Redis uses bounded cache/rate-limit connection pools, socket/connect deadlines and health checks. The independent JSON-cache Redis pool is closed during application shutdown. Invalid JSON cache entries are deleted and treated as misses; Redis transport failures are not swallowed.
- Pool limits are per process. Operators must budget them against API worker count and PostgreSQL max_connections before deployment; defaults are starting points, not measured optimums.

## Eighth pass — Intelligence PostgreSQL and subscription jobs

- Intelligence document storage now uses a lazy psycopg pool (1–8 connections, max 32 waiters, 5-second checkout/connect timeouts, 30-minute lifetime and 5-minute idle recycle). Explicit connect_factory injection remains for deterministic tests; runtime shutdown closes the pool. Added the psycopg pool extra and lifecycle tests.
- Subscription API Redis has explicit connection/keepalive deadlines and capped reconnect backoff while preserving BullMQ's maxRetriesPerRequest=null. Public active plans use a 5-second process-local TTL with in-flight request coalescing; no private, payment or entitlement data is cached.
- Subscription maintenance scans use ordered ID-keyset pages of 100, minimal Prisma selects and at most five concurrent Telegram notifications. Expiration uses conditional ACTIVE-to-EXPIRED updates so only the process that wins the transition sends an expiry notice. Telegram sends have an 8-second deadline. Added tests for keyset stability, concurrency bounds, error handling and async TTL caching.
- No payment verification, subscription entitlement rules, database schema or production state was changed in this pass.

## Ninth pass — X and Telegram Collector connection budgets

- X Collector keeps its existing default pool size of 20 but now rejects invalid/unbounded overrides. Idle timeout, connection timeout and statement timeout are configurable within strict bounds; worker application_name is capped to PostgreSQL's 63-character limit.
- Telegram Collector pool is configurable (default max=4, 5-second connect timeout, 30-second idle timeout) and validated at startup. Both collectors now have regression tests for defaults, allowed overrides and unsafe values.
- No migration or external database operation was run. Actual pool sizing must be tuned against the number of collector processes, active workers and PostgreSQL max_connections.

## Verification status

Regression tests were added for the infrastructure and collector changes. GitHub Actions results are authoritative and must complete before merging. No end-to-end latency benchmark has yet been run, so no measured speedup is claimed.


## Tenth pass — cache invalidation and notification delivery semantics

- Subscription plan TTL cache now uses a generation guard: clearing a cache while a database read is in flight prevents that stale response from repopulating the cleared cache. Existing callers awaiting the old request still receive its result; only the cache write is invalidated.
- Telegram notification delivery now returns an explicit boolean. Renewal reminders are marked sent only after the send path succeeds; failed sends remain eligible for the next maintenance cycle and are still written to the notification log. Other callers may continue to ignore the result without changing their response behavior.
- Intelligence psycopg pool checkout timeouts are translated to the store's stable StorageError contract rather than leaking pool/connection details. Added a regression test for timeout error wrapping.


## Eleventh pass — PostgreSQL queue connection reuse

- Intelligence's PostgreSQL job queue now uses its own lazy bounded psycopg pool (1–4 connections, max 32 waiters, 5-second checkout/connect timeouts, 30-minute lifetime and 5-minute idle recycle). High-frequency claim, status and result operations no longer establish a new TCP connection for every operation. Queue and document pools are both closed by the existing runtime lifecycle.
- Added queue-pool lifecycle/configuration tests and closed both worker pools in the live integration test. The separate queue pool has a smaller cap than the document pool to bound aggregate database pressure.
