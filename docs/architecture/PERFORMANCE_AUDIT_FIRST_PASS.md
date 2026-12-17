undefined

## Infrastructure follow-up — SQLAlchemy and Redis lifecycle

- FastAPI SQLAlchemy now uses a bounded configurable async pool for PostgreSQL (defaults: 10 base connections + 10 overflow, 30-second checkout timeout, 30-minute recycle, LIFO reuse). SQLite is deliberately kept on its dialect-appropriate pool and gets a 30-second busy timeout; QueuePool-only settings are not passed to SQLite.
- Redis clients now use bounded connection pools, socket/connect deadlines and periodic health checks. The independent JSON-cache Redis pool is explicitly closed on FastAPI shutdown instead of surviving the app lifecycle. Invalid JSON cache entries are deleted and treated as misses; Redis transport failures are not swallowed.
- Added settings-boundary and engine-option tests. Pool sizes are conservative starting defaults, not measured optimums; production concurrency and PostgreSQL max_connections must be considered before deployment.
