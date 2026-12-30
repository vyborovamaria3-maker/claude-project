# RabbitMQ and Celery recovery inventory

**Audit date:** 2026-12-30  
**Scope:** repository review and owned synthetic Docker recovery fixtures. No production host, live broker, database, queue, credential, or backup artifact was accessed. This document is not evidence of a live deployment or successful production recovery. Current implementation and fixture evidence are in [periodic recovery](PERIODIC_OUTBOX_RECOVERY.md).

## 1. Topology found in source

The production Compose file is `solana-launcher/docker-compose.production.yml`.

| Component | Configuration found | Recovery implication |
|---|---|---|
| RabbitMQ | `rabbitmq:3-management-alpine`, named volume `rabbitmq-data:/var/lib/rabbitmq` | Persistent local broker state, not an independent backup |
| Celery worker | Backend image; `celery -A app.tasks.celery_app:celery_app worker` | Consumes broker tasks |
| Celery Beat | DatabaseScheduler with PostgreSQL dispatch/completion ledger | PostgreSQL fences publisher ticks and reconstructs pending periodic work |
| Celery broker | `amqp://potapoff:…@rabbitmq:5672//` | RabbitMQ is the task transport |
| Celery result backend | Redis DB 1 | Results are separate from task messages |
| Application Redis | Redis DB 0 | Separate application state; do not confuse it with the Celery broker |

The production Compose file also starts backend and Twitter discovery services with the same broker/result-backend configuration. The profile-gated Telegram intelligence service does not declare Celery broker settings in the inspected service block.

## 2. Celery configuration

Source: `solana-launcher/backend/app/tasks/celery_app.py`.

- JSON task and result serializers.
- JSON-only accepted content.
- UTC scheduling enabled.
- The default celery queue and exchange are explicitly durable. Messages use
  persistent delivery mode and worker prefetch is one. Publisher retries are
  bounded, and broker connection recovery is enabled at startup.
- Early acknowledgement remains the default. The verified wallet-link
  projection and transactional periodic wrapper use late acknowledgement and
  worker-loss redelivery. No global replay safety is assumed.

### Beat schedule declared in source

| Task | Interval | Initial recovery classification |
|---|---:|---|
| `app.tasks.etl.collect_tokens` | 300 s | Periodic/reconstructible trigger; verify service-level deduplication |
| `app.tasks.etl.refresh_metrics` | 3600 s | Periodic/reconstructible trigger; verify idempotency |
| `app.tasks.etl.refresh_links` | 86400 s | Periodic/reconstructible trigger; verify idempotency |
| `app.tasks.etl.bootstrap_jobs` | 900 s | Periodic/reconstructible trigger; inspect uniqueness constraints |
| `app.tasks.intelligence.evaluate_matured_outcomes` | 900 s | Periodic/reconstructible trigger; inspect outcome uniqueness |
| `app.tasks.kols.sync_trade_events` | configurable, default 1200 s | Periodic/reconstructible trigger; task source documents unique event-key deduplication |
| `app.tasks.kols.refresh_metrics` | 300 s | Periodic/reconstructible trigger; uses Redis lock with TTL |

The Beat schedule is configured in Python. Runtime intent and completion now live in PostgreSQL. A transaction lock admits one publisher tick across multiple processes. Two actual Beat subprocesses and replacement were tested. The approved rollout must replace all old file-backed publishers so they cannot bypass the ledger. Interval timing and coalescing are documented in the periodic recovery runbook.

## 3. Task implementation notes

### ETL tasks

Source: `solana-launcher/backend/app/tasks/etl.py`.

Tasks create an async DB session, call a service function, commit on success, roll back on exception, and dispose the engine. This is a useful transactional boundary, but does not by itself prove the service operation is idempotent. Inspect the service-level unique keys and external side effects before allowing automatic replay.

### Intelligence evaluation

Source: `solana-launcher/backend/app/tasks/intelligence.py`.

Matured-outcome evaluation uses the same commit/rollback transaction pattern and is scheduled periodically. Confirm outcome rows are uniquely keyed and repeated evaluation cannot double-count or overwrite newer results.

### KOL tasks

Source: `solana-launcher/backend/app/tasks/kols.py`.

- Refresh and trade-sync tasks use Redis locks with finite TTLs.
- A Redis lock prevents overlapping execution but is not a durable queue or idempotency key.
- The trade-sync task docstring states that a unique event key makes retries idempotent. Verify the actual database constraint and upsert path before treating that claim as proven.
- If Redis is unavailable, the lock helper returns a skipped result. This behavior should be included in recovery/monitoring tests so a skipped task is not mistaken for completed work.

### Notifications and producer inventory

Source: `solana-launcher/backend/app/tasks/notifications.py` and `solana-launcher/backend/app/api/v1/tasks.py`.

- The inspected notification task is a demo implementation that returns a queued-demo status; it does not send an external notification.
- The inspected API producer calls `send_demo_notification.delay(...)`.
- Complete local application-source search finds this `.delay()` API producer and the new outbox scheduler's `send_task()` producer. Its payload is only an authoritative ledger key. The seven Python Beat entries enter that scheduler. The direct wallet refresh uses a bounded two-second connection retry and configured backoff. No other application `apply_async()` or explicit ETA producer was found. External runtime producers remain unverified.

## 4. What a broker backup does and does not preserve

- A RabbitMQ definitions export captures broker topology/configuration (for example exchanges, queues, bindings, users and policies, depending on export scope).
- A definitions export is **not** a queued-message backup.
- Copying a live RabbitMQ data volume at the filesystem level is not accepted as a consistent backup procedure.
- A broker volume is node-local persistence. It does not protect against host/volume loss, accidental deletion, corruption, or ransomware.
- RabbitMQ ready, unacknowledged, delayed, and retry state must be considered separately in a recovery design.
- Redis DB 1 task results are separate from RabbitMQ messages. Restoring one without the other may create missing or stale task-result state.

## 5. Safe recovery design sequence

1. Complete producer inventory across API routes, scheduled jobs, event handlers, management commands, and external integrations.
2. Record effective broker topology, queue durability, message delivery mode, acknowledgement behavior, prefetch, retry/ETA behavior, and worker concurrency from the exact deployed image/configuration.
3. Classify every task:
   - reconstructible from authoritative PostgreSQL state or a source event;
   - safely replayable with proven idempotency;
   - irreducible durable work that requires message preservation.
4. For reconstructible work, use a bounded reconciliation/outbox process with stable idempotency keys and duplicate suppression.
5. For irreducible work, choose a RabbitMQ-supported consistent backup/restore strategy and rehearse it against an isolated broker. Treat definitions as a separate artifact.
6. Define whether Redis DB 1 result state is discarded/rebuilt or backed up separately. Do not treat result records as the task payload.
7. Test worker reconnect, Beat singleton behavior, queue depth, ready/unacked/retry state, duplicate delivery, and application-level completion after restore.
8. Set and measure RPO/RTO, retention, alerting, access controls, and ownership.

## 6. Production safety constraints

- No production queue purge, replay, or requeue as part of this audit.
- No live RabbitMQ volume copy.
- No production credential access or broker connection.
- No blanket enabling of late acknowledgements until task idempotency and retry behavior are reviewed.
- No automatic replay of messages with financial or external side effects.
- All implementation tests must use synthetic tasks and an isolated broker first.

## 7. Evidence required before marking recovery verified

For a specific production recovery point, attach:
- physical host/provider and Compose project identity;
- broker image digest and RabbitMQ version;
- queue/exchange/binding/policy inventory;
- backup timestamp, artifact identity, independently recorded SHA-256;
- verified encryption and independent off-host destination;
- restore into an isolated broker from the off-host artifact;
- queue/message-state assertions appropriate to the selected backup strategy;
- worker reconnect and duplicate-delivery test results;
- application-level reconciliation evidence;
- measured recoverable-data timestamp and end-to-end application-ready restore time.

Until this evidence exists, RabbitMQ recovery remains **NOT VERIFIED**.


## 8. Additional idempotency defect found during task review

A deeper inspection of `solana-launcher/backend/app/services/etl.py` found a concrete replay hazard in `sync_wallet_links_and_top_wallets()`:

- It scans all existing `WalletTrade` rows and derives wallet pairs sharing tokens.
- For an existing `WalletLink`, it increments `shared_tokens_count` for every shared token on every run.
- The model only has a unique key for the wallet pair, not a per-pair/token contribution key. The JSON `details` field retains only one token identifier, not the full set.
- Celery Beat schedules `refresh_links` daily, and `run_full_collection()` also invokes the same function.

Therefore a retry or ordinary rerun against unchanged source trades can inflate `shared_tokens_count` and `similarity_score`. This is a confirmed code-level defect, not merely a theoretical delivery-semantics concern.

Tracking: [Issue #419](https://github.com/vyborovamaria3-maker/claude-project/issues/419).

PR #420 corrected this defect and verified repeat runs, concurrent PostgreSQL workers and full-collection rollback. The distinct-token projection, canonical pairs and private preview/reconciliation procedure replace the former increment behavior. PR #418 now routes periodic projection work through the completion ledger. The full-collection management task stays outside automated periodic replay. No historical production repair was applied.
