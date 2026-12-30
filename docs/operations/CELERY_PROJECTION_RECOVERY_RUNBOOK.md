# Wallet-link projection recovery

The actual refresh task is reconstructible from PostgreSQL WalletTrade rows.
PR #420 derives exact aggregates under a transaction lock. Duplicate delivery
can repeat the calculation without adding contributions. Celery task IDs remain
correlation identifiers. They are not a general deduplication mechanism.

The durable celery queue/exchange use persistent messages and prefetch one.
The direct refresh_links task and transactional periodic wrapper acknowledge
after completion and reject on worker loss. Direct refresh_links retries
transient connection errors at most three times. Other direct entrypoints keep
early acknowledgement. The seven periodic operations use the database ledger
described in [periodic recovery](PERIODIC_OUTBOX_RECOVERY.md).

Recovery sequence

1. Establish PostgreSQL integrity and migration state from the reviewed backup.
2. Recover the matching RabbitMQ version, node identity and topology using the
   broker's supported procedure. A definitions export contains topology only.
   Never label it as queued-message backup or copy a live broker volume.
3. Keep Beat stopped during inspection. Record ready, unacked, delayed and retry
   counts. Check for an existing refresh before manually enqueueing a replacement.
4. Start one worker and observe actual application completion in PostgreSQL.
   Replaying the projection retains exact counts and repairs missing derived state.
5. If Redis result DB 1 was lost, restart workers and result consumers against
   the recovered endpoint. A PENDING result does not prove that the database
   operation was not committed. Reconstruct the verified projection from source.
6. Confirm broker stability, PostgreSQL aggregates and monitoring before resuming
   a single Beat process. Do not replay all task types with the same policy.

The owned Docker test uses RabbitMQ 3, Redis 7 and PostgreSQL 16. It verifies
queued-message persistence across broker restart, duplicate delivery with one
correlation key, worker termination with an unacked refresh, a replacement
worker, a terminated task database connection and retry, lost result metadata
and application completion after worker/result-consumer restart. No real data,
production queue or existing volume is used.

Local delivery-policy and recovery checks passed three tests. The recovery
rehearsal completed in about 56 seconds. This is a fixture duration.
Production RPO and RTO are NOT VERIFIED. No independent storage is available.
The follow-up verified database-fenced Beat ticks, durable outbox/completion
and lost-queue reconstruction for all seven periodic operations. RabbitMQ cold
restore of irreducible messages, arbitrary delayed-message recovery, production
retention and measured alert thresholds remain open.
There is no production queued-message backup claim.

To roll back, revert the queue policy and task options together and restart
workers through the reviewed deployment procedure. Inspect in-flight deliveries
before changing acknowledgement behavior. Do not purge queues or remove volumes.

References are the [Celery acknowledgement guide](https://docs.celeryq.dev/en/stable/userguide/tasks.html)
and [RabbitMQ backup guide](https://www.rabbitmq.com/docs/backup).
