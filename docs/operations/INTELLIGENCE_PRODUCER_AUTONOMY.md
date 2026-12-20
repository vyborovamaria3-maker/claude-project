# Local Intelligence producer autonomy — Stage 1

Status: implementation proposal on feat/intelligence-producer-autonomy-20261202. This is code and configuration only. No live X account, Telegram session, Alchemy RPC, source database, destination database, production host, migration, or scheduled task was accessed or activated.

## What the supervisor will run

With the explicit opt-ins below, intelligence/scripts/supervise.mjs runs the existing bounded X mint verifier and Telegram mint resolver as supervised child processes while its existing X, Telegram, and Blockchain outbox loops continuously deliver source events to the separate Intelligence PostgreSQL database.

- X: x-collector/scripts/verify-x-token-links.ts, bounded by tweet count and Alchemy RPC request count. Its numeric tweet cursor is stored in intelligence_producer_state; failed runs do not advance it.
- Telegram: tg-collector/src/analytics/resolve-token-candidates.ts, bounded by candidate count. The scheduled path verifies the existing migration ledger and never applies migrations.
- Blockchain: the supervisor continuously drains the existing SQLite outbox. It does not start wallet collection, add RPC calls, or change collection budgets.

The child processes use the existing source databases and the existing Alchemy endpoint. This scheduler does not start the X collector or Telegram worker; those existing collection processes must already be running with their source outbox opt-ins if new social observations are expected. It does not start X browser sessions, Telegram MTProto sessions, X posting, purchases, or any trading action. For new Blockchain token events, the existing Launcher collector must separately be running with BLOCKCHAIN_INTELLIGENCE_OUTBOX_ENABLED=true and BLOCKCHAIN_INTELLIGENCE_TOKEN_EVENTS_ENABLED=true; this supervisor only drains events already written to SQLite.

## Required destination migration

Review and apply intelligence/migrations/022_producer_scheduler_state.sql to the intended Intelligence PostgreSQL database only after its backup and restore have been verified. The supervisor checks for this table before starting scheduled producers. It never applies migrations.

The state table stores only the X cursor, producer status, timestamps, bounded counters and allowlisted error codes. The companion RPC budget table stores UTC-day request reservations and committed counts. Neither table contains credentials, source text, message content or provider responses.

## Explicit opt-ins

All flags default to off. Set these in the secured runtime environment; never commit connection strings, RPC URLs containing keys, or credentials.

Common supervisor and destination:
- INTELLIGENCE_ETL_ENABLED=true
- INTELLIGENCE_SUPERVISOR_ENABLED=true
- INTELLIGENCE_DATABASE_URL=<separate Intelligence PostgreSQL DSN with the reviewed ETL DML grants; not the API read-only role>
- SOLANA_TRADE_DB_PATH=<absolute path to existing trade.db>
- X_SOURCE_DATABASE_URL=<existing X PostgreSQL DSN with only required read, source-outbox and verifier-write grants>
- TG_SOURCE_DATABASE_URL=<existing Telegram PostgreSQL DSN with only required read, source-outbox and resolver-write grants>
- ALCHEMY_SOLANA_RPC_URL=<HTTPS Alchemy Solana RPC>
- INTELLIGENCE_PRODUCER_DAILY_RPC_BUDGET=<explicit shared UTC-day RPC request cap>

Enable both scheduled producers:
- INTELLIGENCE_PRODUCERS_ENABLED=true
- INTELLIGENCE_X_MINT_VERIFIER_ENABLED=true
- INTELLIGENCE_TG_TOKEN_RESOLVER_ENABLED=true

X source gates:
- X_INTELLIGENCE_OUTBOX_ENABLED=true
- X_INTELLIGENCE_TOKEN_LINKS_ENABLED=true
- X_INTELLIGENCE_MINT_VERIFY_ENABLED=true

Telegram source gates:
- TG_INTELLIGENCE_OUTBOX_ENABLED=true
- TG_INTELLIGENCE_TOKEN_LINKS_ENABLED=true

Blockchain event-emission gates (set only in the existing Launcher collector environment):
- BLOCKCHAIN_INTELLIGENCE_OUTBOX_ENABLED=true
- BLOCKCHAIN_INTELLIGENCE_TOKEN_EVENTS_ENABLED=true

The X verifier has a default batch of 20 tweets and at most 20 unique RPC requests per run (the scheduler hard-caps this at 30). Its per-run RPC reservation cannot be configured below 3 because one tweet can contain up to three candidate mints. The Telegram resolver defaults to 100 candidates per run and the scheduler hard-caps it at 100. Both run every 15 minutes by default, with bounded timeouts and exponential retry backoff. The daily budget is mandatory and must cover at least one full reserved batch for every enabled producer (120 requests with the default X/TG settings). This ledger covers only these two scheduled child processes; it is not an account-wide cap for manual scripts, other collectors or unrelated Alchemy users. Coordinate those callers separately. A reservation is made before a child starts; a successful run is charged its reported request count, while a failed or interrupted run consumes the full reservation to avoid exceeding the cap after an uncertain outcome. Optional limits and intervals are validated in producer-scheduler.mjs.

The Telegram scheduled child receives TG_TOKEN_RESOLVER_ENABLED=true from the supervisor and is invoked with --scheduled --no-migrate. Direct manual use of the existing resolver command is unchanged.

## Local launch

From the repository root, install full dependencies in `intelligence/`, `x-collector/` and `tg-collector/`, then build Intelligence using the repository's normal setup. Keep the X/TG development dependencies installed: their scheduled TypeScript entrypoints require `tsx`. Then from intelligence:

    npm run build
    $env:INTELLIGENCE_ETL_ENABLED='true'
    $env:INTELLIGENCE_SUPERVISOR_ENABLED='true'
    node scripts/supervise.mjs --sources x,tg,blockchain

The example above is a foreground launch. The producer scheduler is still disabled until all producer opt-ins are explicitly set. Do not point it at a live database until backups, migration ledgers, least-privilege roles, RPC budget and source flags have been reviewed.

## Windows Task Scheduler

After persisting the required environment variables in the current user's Windows environment and applying migration 022, run from PowerShell:

    .\scripts\install-windows-task.ps1

The installer registers a current-user logon task with one-minute restart-on-failure and ignores duplicate instances. It stores no passwords or connection strings in the task definition. It does not start the task immediately. Remove it with:

    .\scripts\install-windows-task.ps1 -Uninstall

The task runs only while that user is logged in. For a server deployment, use a separately reviewed service account and service manager; this local task is not a production deployment recipe.

## Recovery and failure behavior

- PostgreSQL advisory lock prevents two producer schedulers from spending RPC budget concurrently. A process crash releases the lock when its database connection closes.
- A daily budget reservation is charged conservatively on child failure or interruption. If the destination is unavailable, the scheduler fails closed rather than launching an unbudgeted RPC child.
- X cursor is committed to Intelligence PostgreSQL only after the child returns a valid bounded result. A failed or interrupted run leaves the previous cursor intact.
- X and TG source outboxes remain the transactional source of truth. Event identities retain the exact verification observation clock. If a process crashes after a source outbox commit but before the destination cursor is saved, the last bounded X batch may be re-verified and produce a second historical observation. This is intentional at-least-once behavior; it avoids collapsing distinct evidence payloads under one event key. The replay is bounded by the configured batch and RPC limits.
- The ETL consumer retains its existing lease, retry, ACK-after-destination-commit and replay behavior. An interrupted delivery is recovered by the outbox lease lifecycle.
- Child environments are allowlisted; package-local .env files are not loaded, and the X verifier receives a minimal config without notification credentials. Child stdout is parsed only for an allowlisted JSON result. Raw stderr, SQL errors, provider responses, URLs and child process output are not forwarded to supervisor logs.
- Health and producer state are local PostgreSQL/stdout records. External alert delivery, off-host backups and measured RPO/RTO remain separate operator gates.

## Verification boundary

CI can validate parser bounds, producer scheduling state transitions, child output handling, source-side idempotency, and existing isolated producer-to-consumer tests. It cannot prove live provider credentials, real source data coverage, actual RPC costs, physical backup/restore, or automatic task startup on the user's machine. Production activation remains a separate explicit operator decision.
