undefined

## Infrastructure follow-up — SQLAlchemy and Redis lifecycle

- FastAPI SQLAlchemy now uses a bounded configurable async pool for PostgreSQL (defaults: 10 base connections + 10 overflow, 30-second checkout timeout, 30-minute recycle, LIFO reuse). SQLite is deliberately kept on its dialect-appropriate pool and gets a 30-second busy timeout; QueuePool-only settings are not passed to SQLite.
- Redis clients now use bounded connection pools, socket/connect deadlines and periodic health checks. The independent JSON-cache Redis pool is explicitly closed on FastAPI shutdown instead of surviving the app lifecycle. Invalid JSON cache entries are deleted and treated as misses; Redis transport failures are not swallowed.
- Added settings-boundary and engine-option tests. Pool sizes are conservative starting defaults, not measured optimums; production concurrency and PostgreSQL max_connections must be considered before deployment.


## Eighth pass — bounded database pools and subscription background work

- Intelligence PostgreSQL storage now uses a lazy psycopg connection pool (1–8 connections, max 32 waiters, 5-second checkout/connect timeouts, 30-minute lifetime and 5-minute idle recycle). Explicit connect_factory injection remains for deterministic unit tests; store shutdown closes the pool. Added psycopg pool dependency and pool lifecycle tests.
- FastAPI SQLAlchemy uses a bounded configurable async pool for non-SQLite databases (10 base + 10 overflow, 30-second checkout, 30-minute recycle, LIFO). SQLite deliberately retains dialect-appropriate pooling and receives a 30-second busy timeout. Redis clients have connection caps, socket deadlines and health checks. The independent JSON-cache Redis pool is closed during application shutdown; corrupt cache JSON is deleted and treated as a miss, while Redis transport failures still surface.
- Subscription API Redis has bounded connection establishment/reconnect backoff while preserving BullMQ's maxRetriesPerRequest=null. Public active plans use a 5-second process-local TTL with in-flight request coalescing; no private, payment or entitlement data is cached.
- Subscription maintenance uses ID-keyset pages of 100, minimal Prisma selects and at most five concurrent Telegram notifications. Expiration uses conditional ACTIVE-to-EXPIRED updates so only the process that wins the state transition sends an expiry notice. Telegram sends have an 8-second deadline. Added tests for keyset stability, concurrency bounds, error handling and async TTL caching.
- No production credentials, payment verification, database schema, live DB/Redis state or deployments were changed. Pool defaults require workload-specific tuning against actual connection limits before production rollout.
