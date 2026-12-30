# Database inventory and isolated backup/restore runbook

This runbook supports P0 issue #172. It separates repository-derived logical data domains from operator-verified physical deployments. A row in the registry is **not** proof that a server, container, volume or file currently exists in production. Keep every unknown deployment fact as `UNKNOWN` until an authorized operator collects evidence.

## 1. Source-derived registry (not a physical instance count)

The registry below is derived from repository configuration and application code. The current physical production instance count remains **UNKNOWN**.

| ID | Logical data domain | Engine / logical store | Repository evidence | Backup coverage visible in code | Live placement / status |
|---|---|---|---|---|---|
| DB-01 | POTAPoff product backend/workers | PostgreSQL 16, database `potapoff`, Compose volume `postgres-data` | `solana-launcher/docker-compose.production.yml`, `solana-launcher/docker-compose.yml` | Central bundle: `postgres.dump`, globals and role/ACL fingerprint | Host, cluster, volume ID, running state UNKNOWN |
| DB-02 | Admin / Control Center | PostgreSQL 17, database `potapoff_admin`, volume `admin-postgres-state` | `admin-site/docker-compose.yml`, `ADMIN_STATE_POSTGRES_DSN` | Central bundle: `admin-postgres.dump`, globals and role/ACL fingerprint | Host, cluster, volume ID, running state UNKNOWN |
| DB-03 | Python Intelligence worker | SQLite `intelligence.sqlite3`, path `/var/lib/potapoff-intelligence/intelligence.sqlite3`, volume `intelligence-state` | `admin-site/docker-compose.yml`, `POTAPOFF_INTELLIGENCE_DB` | Central bundle: `intelligence.sqlite`, SQLite Online Backup API | File existence, host/volume, writer and owner UNKNOWN |
| DB-04 | Node cross-source Intelligence destination | PostgreSQL via `INTELLIGENCE_DATABASE_URL`; optional writer identity `INTELLIGENCE_AI_DATABASE_URL` | `docs/architecture/DATA_CONTRACTS.md`, `intelligence/on-demand.env.example` | Shared direct-URL backup wrapper `intelligence/scripts/backup-postgres.sh`; SHA-256, optional age + Rclone byte verification; isolated PG16 CI fixture | Production endpoint, DB name, version, host, schedule and off-host copy UNKNOWN |
| DB-05 | X Collector source | PostgreSQL; example DB `x_collector` | `x-collector/.env.example`, `x-collector/scripts/backup-windows.ps1` | Custom-format backup script exists | Windows host/task, current rows and off-host copy UNKNOWN |
| DB-06 | Telegram Collector source | PostgreSQL; example DB `tg_collector` | `tg-collector/.env.example`, `tg-collector/scripts/backup.sh`, `restore-check.sh` | Custom-format dump, TOC check and optional Rclone path exist | Host, scheduled task, Rclone destination and restore status UNKNOWN |
| DB-07 | Blockchain / trade analytics | SQLite `trade.db`, WAL-aware | `solana-launcher` frontend mount and central backup script | Central bundle: `trade.db`, better-sqlite3 Online Backup API | Authoritative file, host/volume, writer and row counts UNKNOWN |
| DB-08 | Memecoin Intelligence | PostgreSQL 16, default DB `memecoin`, Compose volume `postgres_data` | `memecoin-intelligence/docker-compose.production.yml` | Shared Compose-mode backup/restore wrapper; dedicated read-only backup identity documented; synthetic PG16 direct + private-port Compose CI restore | Whether deployed, host, volume, schedule, independent off-host copy and live restore UNKNOWN |
| DB-09 | Subscription service | PostgreSQL 16, default DB `solsub`, Compose volume `postgres_data` | `solana-subscription-service/docker-compose.prod.yml` | Shared Compose-mode backup/restore wrapper; dedicated read-only backup identity documented; synthetic PG16 encrypted/byte-verified isolated restore | Whether deployed, host, volume, schedule, independent off-host copy and live restore UNKNOWN |
| DB-10 | Admin legacy/fallback audit-control state | Conditional SQLite `audit.db`, default `/var/lib/potapoff-admin/audit.db`, volume `admin-state` | Base factory creates SQLite stores; `main_admin.py` replaces them with PostgreSQL stores when production DSN is configured; deploy script snapshots before migration | Local migration-safety snapshot when present; **not** a fifth central daily artifact | Not a separate confirmed production DB in PostgreSQL mode. Presence, remaining rows and migration reconciliation UNKNOWN |
| DB-11 | Telegram MiniApp legacy/demo backend | SQLite via Prisma, example `file:./dev.db`; User/Payment models | `telegram-miniapp/backend-new/prisma/schema.prisma`, README | No production backup path established | Demo/legacy candidate; no production deployment established |
| DB-12 | Launcher Telegram bot task store | SQLite `data/telegram.db`, WAL mode; tasks/agents/user_settings | `solana-launcher/lib/telegram/db.ts`, Telegram bot handlers | No central backup inclusion identified | Process/host, file existence and persistence UNKNOWN |

**Important distinctions**

- DB-03 is Python Intelligence **SQLite**, not PostgreSQL. DB-04 is the separate Node Intelligence PostgreSQL destination.
- DB-10 is a conditional legacy/fallback source. Production Compose supplies `ADMIN_STATE_POSTGRES_DSN`, making Admin PostgreSQL the intended runtime authority after cutover. Do not count DB-10 as an additional independent live database without host-side and table-level evidence.
- DB-11 and DB-12 are optional/local code paths, not confirmed production deployments.
- DB-01/02/08/09 Compose volumes are configuration evidence, not proof of running production instances.
- Redis and RabbitMQ are persistent infrastructure, not additional relational application databases. Record their persistence/queue recovery separately.

## 2. Central backup boundary and SSH trust

The inspected central `backup-production.sh` bundle contains four primary database artifacts:

1. `postgres.dump` — product PostgreSQL.
2. `admin-postgres.dump` — Admin PostgreSQL.
3. `trade.db` — Blockchain SQLite.
4. `intelligence.sqlite` — Python Intelligence SQLite.

It also includes role/ACL metadata, recovery configuration and a SHA256 manifest. The verifier requires the complete file set and an exact canonical manifest; it restores both PostgreSQL archives into disposable containers and checks both SQLite files independently.

The central bundle does **not** include DB-04/05/06/08/09, DB-11/12, Redis or RabbitMQ. Separate code-level backup/restore helpers now exist for DB-04 (Node Intelligence direct-URL mode) and DB-08/09 (Memecoin/SolSub Compose-mode wrappers); `.github/workflows/database-backup-restore-ci.yml` exercises synthetic PostgreSQL fixtures, including an isolated no-network restore and a private-port Compose fixture. These helpers do not install schedules or establish a real physical target, independent off-host account, live restore or application readiness. DB-10's SQLite file is captured by the Admin deployment migration-safety path when present; that is a local pre-migration snapshot, not evidence of a separate daily/off-host backup. Treat DB-05/06/11/12, Redis and RabbitMQ as explicit coverage gaps, and keep DB-04/08/09 unverified until authorized operator evidence exists.

SSH source audit found the scheduled workflow configured for 02:30 UTC and a pinned-SSH helper that checks the exact host/port key and SHA256 fingerprint with strict host-key checking. The workflow invokes the remote backup script but does not itself transfer the resulting archive to an independent off-host destination. A configured cron and passing synthetic pin tests do not prove that the schedule ran, that the live host key is current, or that a durable off-host copy exists.

Never weaken `StrictHostKeyChecking`, use trust-on-first-use, or use `ssh-keyscan` as a trust source to make a connection succeed.

## 3. Operator physical inventory

Run only from an approved operator identity and authorized host(s). Start read-only. Do not place passwords, DSNs, private keys, tokens, cookies, raw database dumps, wallet secrets or personal data in GitHub or this evidence record.

For each physical store, collect:

- UTC timestamp, operator/ticket, host or managed-service identity, environment and Docker context endpoint kind.
- Compose project/file, running and stopped container names, image digests, mount source/destination/type, named volume IDs and host filesystem/device identity.
- Database engine/version, cluster identity, port/socket, database names, logical schemas, owner, primary/standby role and database size.
- Application/data owner, authoritative writer, replica/stale-copy relationship and data criticality.
- Backup command/policy, last successful backup UTC, artifact identity and checksum, encryption-at-rest and in-transit evidence, independent off-host destination identity, retention and restore owner.
- Source of every fact: config, provider console, live read-only query, filesystem metadata, or CI fixture. Mark fixture evidence as fixture only.

### PostgreSQL evidence

For every reachable cluster, record a stable non-secret cluster/host identifier, server version, database list, size, owner and primary/standby state. Run `docs/operations/postgres-role-cutover-inventory.sql` separately for each application database with a restricted read-only audit login. Do not export password hashes or credential material.

### SQLite evidence

For each candidate file (`trade.db`, `intelligence.sqlite3`, Admin `audit.db`, MiniApp `dev.db`, Telegram bot `data/telegram.db`), record:

- Host + volume + canonical path + file size + mtime + SHA256.
- `PRAGMA integrity_check` and a safe table/row-count summary.
- Active writer/process and WAL/SHM sidecars at collection time.
- Whether it is authoritative, a replica, a migration snapshot, stale, empty or unknown.

Resolve the `trade.db` authority question from the actual host and explain any stale copies. For Admin, compare legacy SQLite rows/table state with PostgreSQL table by table; do not assume the migration completed merely because the deployment script exists.

### Redis and RabbitMQ

Redis remains separate from the relational database count. Shared Compose-mode RDB backup/restore tooling now exists for the Solana Launcher, Memecoin and SolSub Redis 7 services. It snapshots all logical DBs, validates the RDB, writes a SHA-256 sidecar, optionally age-encrypts and byte-verifies Rclone copies, and restores in a disposable Redis 7 container with `--network none`. CI tests one synthetic private-port Redis fixture. This does not establish a production schedule, independent object-store account, live restore or key-level application readiness. RDB does not contain Redis ACL/configuration or replication topology; recover those from reviewed Compose configuration and the secret manager.

RabbitMQ remains a separate broker, not a relational database. No broker snapshot/restore or durable-message export helper is established. Record durable queues, TTL/dead-letter policies, broker volume, whether messages are replayable from authoritative databases, and idempotent replay/duplicate-delivery expectations. A definitions export alone would not preserve queued messages.

## 4. Independent off-host restore rehearsal

This is an operator-only procedure. It must use an independently obtained encrypted off-host copy, not the normal production backup directory.

### Preconditions

- Approved change/incident ticket and named operator/reviewer.
- Off-host storage identity and encryption provenance independently confirmed by the storage/security owner.
- Backup copied to a private, isolated host with no production mounts or route to production.
- The plaintext backup directory and evidence directory are owned by the operator and mode `0700`.
- Independent 64-character SHA256 of the root `SHA256SUMS` manifest obtained from a separate trusted register/channel (not from the copy being tested).
- Reviewed recovery checkout at the exact approved 40-character commit SHA, with verifier and role-fingerprint SQL tracked and unmodified.
- Local Docker endpoint only (`unix://` or `npipe://`); remote Docker contexts are rejected. Sufficient free space on both evidence and Docker storage volumes.

The wrapper does not decrypt archives, prove encryption provenance, or connect to production. It verifies the independent manifest digest, invokes the reviewed verifier, and records **verification elapsed time only**. It does not by itself prove full application/credential recovery or measured RPO/RTO.

### Procedure

1. Record incident/rehearsal start UTC and the newest recoverable committed-data timestamp for each store.
2. Copy/decrypt the approved artifact using the organization's separate approved process. Keep plaintext only on the isolated private host.
3. Verify the SHA256 of `SHA256SUMS` against the independently obtained digest.
4. Check the recovery checkout's exact HEAD SHA and clean tracked verifier files.
5. Confirm the Docker endpoint is local and isolated. Do not mount production paths or expose restore ports.
6. Run `solana-launcher/scripts/run-offhost-recovery-evidence.sh --help` from the reviewed checkout and follow its required arguments: `--backup-dir`, `--expected-manifest-sha256`, `--evidence-dir`, `--code-sha`, `--ticket-id`, and `--confirm-isolated-offhost`.
7. The verifier must restore product and Admin PostgreSQL archives in disposable no-network containers, validate role/ACL fingerprints and application schema contracts, and independently integrity-check/restore the two SQLite artifacts.
8. For DB-04/05/06/08/09 and any deployed DB-11/12, run separate approved isolated restore procedures; these stores are not in the four-artifact central bundle. For each deployed Redis service, restore its encrypted RDB with the Redis verifier and validate known keys. For RabbitMQ, follow the approved broker reconstruction and idempotent message replay procedure; do not infer message recovery from definitions alone.
9. Run application and worker read-only smoke tests against the isolated restore, including service readiness, migrations, required runtime identities and secret/credential recovery using the approved secret manager. Never reuse production credentials on an internet-connected test host.
10. Record sanitized logs, checksums, exact code SHA, test scope, UTC timestamps, failures, reviewer and evidence links. Delete temporary plaintext and credentials under the approved retention procedure.

### RPO and RTO measurement

- **RPO:** incident/rehearsal reference time minus the timestamp of the newest independently recoverable committed data point. Record separately for each store and state how the committed-data timestamp was established.
- **RTO:** elapsed UTC time from declared recovery start to verified application/worker readiness and successful read-only smoke tests. Do not stop the clock at the end of `pg_restore` or checksum verification.
- Report actual measurements and target objectives separately. A configured target is not a measured result. The wrapper's verification duration is not RTO.

## 5. Completion record

- [ ] Every deployed physical database/store inventoried with host/cluster/volume identity.
- [ ] Logical schemas, Redis, RabbitMQ, fixtures and alternative Compose definitions not double-counted.
- [ ] Admin SQLite-to-PostgreSQL migration completion and table-level reconciliation evidenced.
- [ ] Backup freshness, encryption, retention and independent off-host copy evidenced for every deployed store.
- [ ] Independent manifest digest verified from a separate trusted register.
- [ ] Isolated restore completed for the central bundle and each other deployed store, including every deployed Redis instance.
- [ ] Integrity, table/row-count, role/ACL and sanitized sample evidence recorded.
- [ ] Application/worker and runtime identity/credential recovery checked.
- [ ] Actual per-store RPO and end-to-end RTO recorded with UTC timestamps.
- [ ] `docs/architecture/LIVE_TESTS.md` updated with date, exact SHA, run/log links and evidence boundary.
- [ ] Independent reviewer sign-off recorded.
- [ ] No destructive production restore performed.

## 6. Status at source-audit snapshot

| Acceptance item | Status |
|---|---|
| Repository/code-level logical-store registry | DOCUMENTED (source-derived) |
| Physical production instance count | UNKNOWN / NOT VERIFIED |
| Running host/container/volume inventory | NOT RUN |
| Admin migration completion and row reconciliation | UNKNOWN / NOT VERIFIED |
| Central four-artifact bundle local verifier | Implemented in code; live execution not established |
| Independent encrypted off-host copy | NOT VERIFIED |
| Independent off-host restore | NOT RUN |
| DB-04/08/09 backup/restore tooling and synthetic PostgreSQL fixtures | IMPLEMENTED IN CODE / CI; live target and off-host restore NOT VERIFIED |\n| DB-05/06 existing backup/restore scripts and synthetic CI | CODE-LEVEL EVIDENCE; schedule, encrypted off-host and live restore NOT VERIFIED |\n| DB-11/12 optional/demo SQLite backup and restore | NOT VERIFIED |\n| Launcher/Memecoin/SolSub Redis RDB tooling and synthetic private-port restore fixture | IMPLEMENTED IN CODE / CI; production schedule and live off-host restore NOT VERIFIED |\n| RabbitMQ durable-message backup/replay | NOT VERIFIED |
| Application/worker and credential recovery | NOT RUN |
| Measured per-store RPO / end-to-end RTO | NOT MEASURED |
| Independent operator sign-off | PENDING |

This runbook is an auditable collection procedure, not proof of production readiness. Keep P0 #172 open until the real-host inventory, independent off-host restore, application/credential checks, measured RPO/RTO and independent sign-off are attached.
