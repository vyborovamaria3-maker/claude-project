# Physical database and persistent-state inventory

**Evidence snapshot:** repository `main` at `99e4b85caf899b7dfa8ad432fc2476b7b07b1883`, inspected 2026-12-20 UTC.  
**Classification:** source/configuration inventory only. This is not a live-host inventory and does not establish that any container, volume, laptop service, cloud database, scheduled job or backup is currently running.

## Decision rule

Do not translate repository services, Compose files, environment examples, database names or CI containers into a count of physical production databases. A physical instance is an actual server/cluster/SQLite file on an identified host or volume. Multiple Compose files may describe alternative deployments of one logical service; a single PostgreSQL cluster may host several logical databases. The live count is therefore **UNKNOWN** until the operator provides a current, read-only host/volume inventory.

## Application database registry

The nine core rows below describe the main application data domains. Admin's `audit.db` (DB-10) is a **conditional legacy/fallback SQLite state file**, not a separately confirmed production database: `main_admin` calls the base-app factory, which initially constructs SQLite stores, then replaces audit/control stores with PostgreSQL when `ADMIN_STATE_POSTGRES_DSN` is configured. The production Compose definition supplies that DSN. Without the DSN, Admin falls back to SQLite. The legacy SQLite file can still be created during startup and is snapshotted before migration when present; whether it contains authoritative rows not yet migrated, stale rows, or only empty schema requires operator evidence. DB-11 and DB-12 are additional optional/local SQLite candidates, not confirmed production deployments.

| ID | Domain / owner | Logical store and engine | Repository evidence | Current physical placement / live status |
|---|---|---|---|---|
| DB-01 | POTAPoff product backend, workers and frontend | PostgreSQL 16; database `potapoff`; Compose volume `postgres-data` | `solana-launcher/docker-compose.production.yml`, `solana-launcher/docker-compose.yml`; production app DSNs target service `postgres` / DB `potapoff` | Production host, cluster identity, volume ID, running state and owner **UNKNOWN**. The two Compose files are deployment definitions, not proof of two instances. |
| DB-02 | Admin / Control Center | PostgreSQL 17; database `potapoff_admin`; volume `admin-postgres-state` | `admin-site/docker-compose.yml`; `ADMIN_STATE_POSTGRES_DSN`, bootstrap/migrator/runtime roles | Host, cluster identity, volume ID, running state and owner **UNKNOWN**. |
| DB-03 | POTAPoff Python Intelligence worker | SQLite file `intelligence.sqlite3`; path `/var/lib/potapoff-intelligence/intelligence.sqlite3` in the Compose service | `admin-site/docker-compose.yml`; `POTAPOFF_INTELLIGENCE_DB`; central backup bundle names `intelligence.sqlite` | Actual host volume, current file existence, writer/worker state and file owner **UNKNOWN**. This is distinct from Node Intelligence PostgreSQL and from Admin PostgreSQL. |
| DB-04 | Node cross-source Intelligence destination | Separate PostgreSQL database configured by `INTELLIGENCE_DATABASE_URL`; optional writer identity `INTELLIGENCE_AI_DATABASE_URL` | `docs/architecture/DATA_CONTRACTS.md`; `intelligence/on-demand.env.example`; ARCH-02 recovery doc explicitly distinguishes this from Python Intelligence SQLite | No deployment Compose service/volume is established by the inspected files. Host, database name, version, owner, running state and backup schedule **UNKNOWN**. |
| DB-05 | X Collector source | Independent PostgreSQL; example DB name `x_collector` | `x-collector/.env.example`; `x-collector/scripts/backup-windows.ps1`; recovery diagnostics describe a local Windows laptop collector | Example DSN points to localhost port 5434, but this is not proof of the current machine or live instance. Host, cluster, volume, version, current rows and backup destination **UNKNOWN**. |
| DB-06 | Telegram Collector source | Independent PostgreSQL; example DB name `tg_collector` | `tg-collector/.env.example`; `tg-collector/scripts/backup.sh`; `tg-collector/scripts/restore-check.sh` | Host, cluster, version, current rows, backup task status and configured Rclone destination **UNKNOWN**. Example configuration is not proof of a deployed server. |
| DB-07 | Blockchain / trade analytics | SQLite `trade.db`, WAL-aware online backup required | `docs/architecture/DATA_CONTRACTS.md`; `solana-launcher` frontend mounts `/app/data/trade.db`; central backup uses SQLite Online Backup API | Actual host/volume/file, active writer, row counts and authority relative to other copies **UNKNOWN**. Resolve the previously flagged `trade.db` authority ambiguity from the operator host. |
| DB-08 | Memecoin Intelligence | PostgreSQL 16; default logical DB `memecoin`; Compose volume `postgres_data` | `memecoin-intelligence/docker-compose.production.yml`, `.env.example` | Whether deployed, host/cluster identity, volume, version, data owner and independent backup **UNKNOWN**. |
| DB-09 | Subscription service | PostgreSQL 16; default logical DB `solsub`; Compose volume `postgres_data` | `solana-subscription-service/docker-compose.prod.yml`, `.env.example` | Whether deployed, host/cluster identity, volume, version, data owner and independent backup **UNKNOWN**. |
| DB-10 | Admin legacy/fallback audit-control SQLite | SQLite `audit.db`; configured default `/var/lib/potapoff-admin/audit.db`; volume `admin-state` | `admin-site/app/main.py` base factory constructs SQLite `AuditStore`/`ControlStore`; `admin-site/app/main_admin.py` replaces them with `PostgresAuditStore`/`PostgresControlStore` when `ADMIN_STATE_POSTGRES_DSN` is set; production Compose supplies this DSN; deployment snapshots legacy SQLite via `backup_admin_state_sqlite.py` when present | Not a separate confirmed production DB when PostgreSQL mode is configured. The file may be created by base-app initialization and may retain pre-cutover rows. Presence, row counts, migration completeness and per-table authority **UNKNOWN**. Treat as a legacy recovery artifact until operator evidence says otherwise. |
| DB-11 | Telegram MiniApp legacy/demo payment backend | SQLite via Prisma; default example URL `file:./dev.db`; models `User`, `Payment` | `telegram-miniapp/backend-new/prisma/schema.prisma`, `.env.example`, and `telegram-miniapp/README.md` explicitly classify it as a demo/legacy subproject | Local/demo store path only in repository evidence. No production deployment, volume, actual database file, live payment data or backup evidence established. Do not treat as canonical Subscription Service. |
| DB-12 | Solana Launcher Telegram bot task store | SQLite `data/telegram.db` (relative to process working directory); tables `tasks`, `agents`, `user_settings`; WAL mode | `solana-launcher/lib/telegram/db.ts`; imported by `telegram-bot/handlers/status.ts` and `handlers/tasks.ts`; `solana-launcher/TELEGRAM_BOT.md` | Optional/local bot store path. Production process/host, actual file existence, persistence volume and backup status **UNKNOWN**. Not the Blockchain `trade.db`. |

The registry contains **nine core application data domains, one conditional Admin legacy/fallback SQLite state file, and two optional/local SQLite candidates**. This is not a count of physical production instances. DB-10 is not an additional independent database when Admin PostgreSQL mode is active; it is a possible pre-cutover/fallback artifact requiring table-level reconciliation. DB-11 and DB-12 must not be counted as production deployments without operator evidence. DB-04, DB-05 and DB-06 have no production placement established by these repository files. DB-01/02/08/09 each have a Compose-defined persistent PostgreSQL volume, but their runtime existence is unverified.

## Persistent infrastructure that is not an application database

| Service | Configured persistence / role | Classification |
|---|---|---|
| POTAPoff Redis | `redis-data`; cache and Celery result backend databases 0/1 | Persistent infrastructure; not a relational application DB. Confirm whether cache/result state is reconstructible and whether any business-critical state is stored there. |
| POTAPoff RabbitMQ | `rabbitmq-data`; Celery broker | Persistent queue infrastructure; not a relational DB. Confirm queue durability, recovery and message replay expectations. |
| Memecoin Redis | `redis_data` | Persistent cache/queue infrastructure; not a relational application DB. |
| Subscription Redis | `redis_data`; BullMQ | Persistent queue/cache infrastructure; not a relational application DB. |

## Backup coverage visible in repository code

| Store | Backup evidence in code | What is not established |
|---|---|---|
| DB-01 product PostgreSQL | `solana-launcher/scripts/backup-production.sh` writes `postgres.dump`, globals and role/ACL fingerprint. | Current scheduled execution, encrypted off-host copy, restore of a real backup and measured RPO/RTO. |
| DB-02 Admin PostgreSQL | Same central script writes `admin-postgres.dump`, globals and role/ACL fingerprint. | Same operator evidence; whether Admin backup job is currently scheduled. |
| DB-03 Python Intelligence SQLite | Same central script uses Python SQLite backup API and stores `intelligence.sqlite`. | Current file/volume existence, off-host copy and real isolated restore. |
| DB-10 Admin legacy/fallback SQLite | `admin-site/deploy/production-deploy.sh` snapshots `audit.db` into the deployment backup directory when present, before the PostgreSQL migration/cutover path. | This is a local migration-safety snapshot, not proof of a separate live production DB or independent off-host backup. Confirm last successful snapshot, whether any rows remain unmigrated, and encryption/off-host replication/retention/restore. |
| DB-11 Telegram MiniApp SQLite | Prisma schema and `.env.example` define `file:./dev.db`. | No production backup/deployment evidence found; likely local/demo scope from README. Verify if any operator has deployed it with real payment/subscription records. |
| DB-12 Telegram bot SQLite | `solana-launcher/lib/telegram/db.ts` opens `data/telegram.db` in WAL mode. | No central backup inclusion or separate backup task identified in this pass. Confirm whether the bot is enabled/deployed and whether this file contains authoritative task/user settings. |
| DB-07 Blockchain SQLite | Same central script uses better-sqlite3 Online Backup API and stores `trade.db`. | Current file authority, source host/volume, independent backup and real restore. |
| DB-05 X Collector | `x-collector/scripts/backup-windows.ps1` implements a custom-format PostgreSQL backup path. | Whether Windows scheduled task is installed/enabled, last successful run, remote copy and real restore. |
| DB-06 TG Collector | `tg-collector/scripts/backup.sh` implements custom-format dump, TOC check and optional Rclone copy. | Whether the job runs, remote is configured, retention is effective and real restore passed. |
| DB-04 Node Intelligence PostgreSQL | ARCH-02 documents a synthetic PostgreSQL dump/restore rehearsal. | Production endpoint, live backup job, inclusion in an actual off-host backup and real restore. |
| DB-08 Memecoin PostgreSQL | Compose and role-provisioning code exist. | A reviewed production backup schedule, off-host copy and restore evidence were not established in this pass. |
| DB-09 Subscription PostgreSQL | Compose and role-provisioning code exist. | A reviewed production backup schedule, off-host copy and restore evidence were not established in this pass. |

**Central-bundle boundary:** the inspected central backup bundle contains the product PostgreSQL, Admin PostgreSQL, Blockchain `trade.db` and Python Intelligence `intelligence.sqlite` stores plus recovery configuration/metadata. It does **not** include Admin legacy/fallback `audit.db`. A separate Admin deployment script snapshots that file locally when present as a migration-safety measure, but off-host durability is not established. No backup workflow was established in this pass for the optional MiniApp `dev.db` or Launcher Telegram bot `data/telegram.db`. Coverage of X Collector, TG Collector, Node Intelligence PostgreSQL, Memecoin PostgreSQL, Subscription PostgreSQL, Redis and RabbitMQ is also not established. Treat each as an explicit coverage gap until independently verified.

## SSH trust and off-host backup boundary

Source inspection of `.github/scripts/prepare-pinned-ssh.sh`, `.github/scripts/test-pinned-ssh.sh`, `.github/workflows/potapoff-backup.yml` and `.github/workflows/potapoff-production.yml` found:

- The backup workflow is scheduled daily at **02:30 UTC** and defaults to the configured self-hosted runner. This is schedule/configuration evidence only; it does not prove the workflow is enabled, has succeeded recently, or has valid secrets.
- Before SSH, the workflow calls `prepare-pinned-ssh.sh` with the operator-provided `SERVER_SSH_KNOWN_HOSTS` and out-of-band `SERVER_SSH_HOST_KEY_SHA256`. The helper validates the exact host/port key and SHA256 fingerprint and writes OpenSSH configuration with `StrictHostKeyChecking yes`, `UpdateHostKeys no`, `BatchMode yes`, and agent forwarding disabled. It explicitly rejects trust-on-first-use / `ssh-keyscan` as a trust source.
- `test-pinned-ssh.sh` includes positive and negative synthetic tests for correct port/fingerprint, default-port mismatch, wrong port, wrong fingerprint and conflicting host keys. This validates code behavior in fixtures, not the current production host key or live SSH path.
- `potapoff-backup.yml` SSHes to the production host and invokes `/opt/potapoff-deploy/scripts/backup-production.sh`. The inspected workflow does not download or upload the generated backup artifact to a separate off-host storage destination.
- `backup-production.sh` writes under `/opt/potapoff-deploy/backups` by default, validates its local bundle with a disposable isolated restore, and deliberately leaves off-host durable copying to the operator. A local backup plus a successful isolated local rehearsal is **not** an independent off-host backup.
- `run-offhost-recovery-evidence.sh` refuses the usual production backup path, requires a private copy on a local Docker endpoint, an independently obtained SHA256 of `SHA256SUMS`, an approved ticket and exact reviewed code SHA. Its evidence JSON explicitly leaves encryption provenance as operator evidence and RPO/RTO as not measured until independently supplied.

**Finding:** SSH host-key pinning is implemented fail-closed and has synthetic negative regressions. Current production fingerprint validity, last successful scheduled run, independent off-host replication, encryption at rest, retention and restore of that off-host copy remain **NOT VERIFIED**. Do not weaken host-key checking or substitute `ssh-keyscan` to make a failed connection work.

## Explicitly not counted

- PostgreSQL role provisioner, migration jobs, backup verifier containers and CI PostgreSQL 16/17 fixtures: transient jobs/test containers, not separate application data stores.
- Redis logical DB numbers (for example 0/1/2): logical namespaces in one Redis service, not separate physical database instances.
- RabbitMQ queues/exchanges: broker state, not PostgreSQL databases.
- Local unit-test fixtures, temporary SQLite databases, response caches and generated artifacts: not production data stores unless an operator proves they are authoritative.
- DB-11 Telegram MiniApp SQLite and DB-12 Telegram bot SQLite are catalogued as optional/local code paths; they are not promoted to production deployments without host/process evidence.
- A Compose service repeated in local and production YAML: alternative configuration evidence, not proof of duplicate live services.

## Operator collection needed to close the physical inventory

Run only on the authorized operator host(s), read-only first. Do not paste secrets, DSNs, decrypted backups, raw wallet/user data or unrestricted logs into GitHub/chat.

1. **Host and deployment scope:** list approved hosts, OS, UTC collection time, Docker context endpoint kind, Compose project names/files, running/stopped containers, image digests and mount source/destination/type. Include laptop/Windows collector hosts and separately operated Memecoin/Subscription hosts if deployed.
2. **PostgreSQL physical identity:** for each reachable cluster, record a non-secret stable host/cluster identifier, server version, port/socket, database names, `pg_database_size`, database owner, active/standby role and persistent volume ID. Run `docs/operations/postgres-role-cutover-inventory.sql` separately for each application DB using a restricted read-only audit login. Do not export passwords or password hashes.
3. **SQLite authority:** locate every candidate `trade.db`, `intelligence.sqlite3`, Admin `audit.db`, MiniApp `dev.db` and Telegram bot `data/telegram.db`, record host + volume + canonical path + file size + mtime + SHA256 + `PRAGMA integrity_check` + safe table/row-count summary. Identify the single authoritative writer/source for `trade.db`; explain replicas, stale copies and any `x_collector` empty-row finding with direct evidence.
4. **Non-DB state:** enumerate Redis persistence mode/AOF/RDB and RabbitMQ durable queues, volume IDs, backup/restore expectations and whether state is reconstructible. Keep these separate from the relational DB count.
5. **Backup proof:** for every row, capture last successful backup UTC, exact artifact identity, encryption status, independent off-host destination identity, manifest digest from a separate trusted register, retention and restore owner. A configured script or green synthetic CI is not a successful production backup.
6. **Restore proof:** copy an approved encrypted off-host artifact to a private isolated host, verify the independently obtained SHA256 of `SHA256SUMS`, and run `solana-launcher/scripts/run-offhost-recovery-evidence.sh` with the reviewed code SHA, approved ticket and isolated local Docker endpoint. Keep decrypted files and private logs on that host. Run separate X/TG/Node Intelligence/Memecoin/Subscription restores where those stores are deployed and not covered by the central bundle.
7. **Recovery objectives:** derive measured RPO from the newest recoverable committed point versus the relevant source commit/time; derive RTO from incident/recovery start to verified application/worker readiness, not merely completion of `pg_restore`. Record exact UTC timestamps, test scope, failures, sanitized evidence links and independent reviewer.

## Status at this snapshot

- Repository/code-level logical-store registry: **DOCUMENTED (source-derived)**.
- Current physical production instance count: **UNKNOWN / NOT VERIFIED**.
- Actual deployed host/volume/container inventory: **NOT RUN**.
- Actual current data authority for `trade.db`: **UNKNOWN**.
- X Collector `x_collector` emptiness/row-count question: **UNRESOLVED**.
- Current backup freshness, encryption, off-host durability and per-store coverage: **NOT VERIFIED**.
- Admin legacy/fallback `audit.db` presence, any unmigrated rows, table-by-table reconciliation with PostgreSQL, and off-host coverage: **UNKNOWN / NOT VERIFIED**.
- Telegram MiniApp `dev.db` and Launcher Telegram bot `data/telegram.db` deployment status and backup coverage: **UNKNOWN / NOT VERIFIED**.
- Real isolated restore of independent encrypted off-host copy: **NOT RUN**.
- Application/worker credential recovery validation: **NOT RUN**.
- Measured RPO / RTO: **NOT MEASURED**.

This registry is an auditable starting point for the operator inventory, not a substitute for it. Keep P0 #172 open until the real-host evidence, real off-host restore, application/credential checks, measured RPO/RTO and independent sign-off are attached.
