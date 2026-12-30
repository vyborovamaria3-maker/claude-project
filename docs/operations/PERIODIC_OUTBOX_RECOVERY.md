# Durable periodic work and Beat recovery

The seven configured periodic operations now use a PostgreSQL outbox. This is
an application recovery mechanism for database-writing collection and analysis.
It is not a backup of RabbitMQ messages and does not cover arbitrary ETA jobs,
payments, invitations or external notifications.

Migration `0030_periodic_outbox` adds `periodic_runs` and a publisher heartbeat.
Production migration and enabling this scheduler require the normal approved
deployment. No production migration or replay was run during this audit.

## Dispatch and execution

Every Beat entry must identify one unique allowlisted operation with a positive
whole-second interval. Arguments and publish overrides fail validation. A
PostgreSQL transaction advisory lock `(21804, 3)` admits one publisher tick
across multiple Beat processes. Intent is committed before broker publication.
The message is persistent and publisher confirmation is enabled. Failure after
publish but before recording dispatch can duplicate the message. The database
ledger suppresses duplicate business writes. Each confirmed publication commits
separately so a later error cannot roll back earlier confirmations. A worker
can also prove receipt of a dispatch when the publisher loses its confirmation.
It records the generation atomically with completion. Retransmission of that
generation cannot double count. The counter tracks confirmed or received
generations and cannot measure unobserved transport attempts.

Keys are `periodic-v1:<task-name>:<UTC-interval-start-epoch>`. At most one
unfinished run is created for each operation. After downtime, missing intervals
are coalesced into the latest interval because these operations fetch current
state. This preserves bounded provider use and does not recreate historical
market observations that the provider no longer supplies. UTC epoch intervals
replace the previous process-relative first-run timing. The first healthy
publisher tick may start current-interval work immediately.

Workers acquire an operation-specific PostgreSQL lock and the ledger row lock.
The service effects and the done record commit together. A crash rolls both
back. Completed duplicates return the stored summary without re-invoking the
operation. Existing direct periodic task entrypoints share the operation lock
but retain their early acknowledgement behavior. The verified wallet projection
and the database-ledger wrapper use late acknowledgement. No global late-ack
change was made. The full-collection management task and demo notification are
outside the periodic allowlist.

This review found and reproduced slotted dataclass serialization failures and
cached date strings in ETL. `asdict` and explicit cached date hydration correct
those paths. Job initialization and outcome evaluation can now defer their
internal commit so periodic completion remains atomic. Public callers retain
their previous default commit behavior.

## Recovery and bounded failures

Beat polls every five seconds. Pending rows not locked by a running worker are
eligible for republication after 120 seconds. A live transaction is never
stolen because of elapsed time. A dead worker releases its PostgreSQL row lock,
allowing redelivery or reconstruction from the ledger after broker loss.
After ten confirmed dispatch generations without completion, the row becomes
blocked and further intervals for that operation stop. This bound counts
dispatches, not proven execution attempts. Operators must investigate worker
health, queue backlog, provider/configuration failures and transaction locks
before authorizing another attempt. No automatic queue purge or ledger reset
is provided. Blocked rows make the Beat health probe fail.

`python -m app.cli.celery_beat_health` checks a publisher heartbeat no older than
60 seconds, the absence of blocked work and pending age below one hour. The
one-hour detection threshold is provisional and requires workload review.
This is a cluster publisher check,
not proof of each local standby process. Monitor pending age, blocked count,
worker readiness and PostgreSQL `pg_stat_activity`/lock waits. A hung transaction
is surfaced through pending age and lock waits; recovery requires stopping the
identified worker. Do not expire a lock and run concurrent business writes.
Representative task limits and production alerts still require measured load.

Redis DB 1 results are disposable for these jobs. The ledger is the completion
authority. Restart affected result consumers after Redis loss. Restore the
ledger consistently with its business tables from the same PostgreSQL backup.
Restoring an older database point can lose completed intervals and source
observations. Production RPO/RTO remain unknown without an independent backup
and measured recovery. No external backup destination is currently available.

Completed keys must be retained while corresponding broker deliveries can
still exist. Automatic ledger deletion is deliberately absent. Review growth
and establish retention jointly with queue/message retention before pruning.

## Verified fixture evidence

Each ETL invocation uses its own async Redis pool and closes it before its
event loop exits. The Docker regression reuses one process across multiple
event loops, including a failed invocation, against the isolated Redis server.

All seven operations pass real-service completion, duplicate and rollback
tests with synthetic data and stubbed read-only providers. Real PostgreSQL
tests show that simultaneous metric workers create one observation, publisher
ticks are fenced, failed publication leaves durable intent, running row locks
are skipped and exhausted attempts block.

The actual Docker rehearsal uses RabbitMQ, Redis and PostgreSQL plus real
worker and Beat subprocesses. It passed two concurrent Beat processes, Beat
replacement, duplicate delivery, worker death/unacked redelivery, transient
database interruption/retry, broker restart and Redis result loss. It also
destroyed only the owned fixture queue, then reconstructed the missing run
from PostgreSQL and verified application completion. The expanded rehearsal
passed in 84.74 seconds on Windows. This duration is not a production RTO.

Cold restore of irreducible RabbitMQ messages and arbitrary delayed/retry jobs
remains unverified. Definitions exports do not preserve their payloads. No
working volume was copied. Production recovery remains unqualified.

## Rollout and rollback

Review migration, resource budgets, coalescing and immediate-first-tick timing
before deployment. Stop the old Beat, apply migration with the approved
migrator, start reviewed workers, then the new Beat. Avoid mixed old publishers
that bypass the ledger. Keep provider reads bounded and inspect the first
interval summaries. A code rollback must stop the new Beat and drain or record
pending wrapper messages before reverting its worker registration. Keep both
ledger tables and their source backup during rollback. Dropping them destroys
deduplication evidence and is not part of code rollback.

Celery's own guidance requires one scheduler for a schedule and task-specific
replay semantics. References are the [periodic task guide](https://docs.celeryq.dev/en/stable/userguide/periodic-tasks.html)
and [task acknowledgement guide](https://docs.celeryq.dev/en/stable/userguide/tasks.html).
