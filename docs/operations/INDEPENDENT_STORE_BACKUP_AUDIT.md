# Independent-store backup coverage audit

**Audit date:** 2026-12-20  
**Scope:** repository source/configuration and CI workflows only. No production host, live database, credential, external storage account or backup archive was accessed. This is not a physical deployment inventory.

## Executive finding

The central POTAPoff backup covers four stores: product PostgreSQL, Admin PostgreSQL, Launcher `trade.db` SQLite and Python Intelligence `intelligence.sqlite3` SQLite. The other independent stores do not have a complete, repository-proven chain of scheduled backup → encrypted off-host copy → isolated restore → application readiness.

A local backup helper, optional remote-copy setting, synthetic CI restore, Compose volume, PostgreSQL WAL or Redis AOF is not evidence that a recoverable off-host production backup exists.

## Coverage matrix

| Store | Repository configuration / owner | Backup implementation found | Restore evidence found | Off-host / schedule evidence | Audit conclusion |
|---|---|---|---|---|---|
| POTAPoff product PostgreSQL | Solana Launcher production Compose; DB `potapoff` | Central `solana-launcher/scripts/backup-production.sh` → `postgres.dump` | `verify-backup-restore.sh`; synthetic PG16/17 restore in ARCH-02 CI | Central SSH-triggered backup workflow exists; it does not itself transfer the archive to independent off-host storage | Code-level local bundle and synthetic restore implemented; off-host durability NOT VERIFIED |
| Admin PostgreSQL | Admin production Compose; DB `potapoff_admin` | Central backup → `admin-postgres.dump` | Same synthetic isolated restore; expanded Admin schema/data contract in PR #369 | Same central SSH workflow; independent copy not established | Code-level backup/restore contract implemented; live restore and off-host durability NOT VERIFIED |
| Launcher Blockchain SQLite | Frontend bind mount `./data:/app/data`, file `trade.db` | Central bundle uses better-sqlite3 Online Backup API | Synthetic WAL fixture, isolated integrity/restore | Included in central bundle, but off-host copy not established | Local snapshot implementation exists; live data and independent copy NOT VERIFIED |
| Python Intelligence SQLite | Admin Compose worker volume `intelligence-state`, file `intelligence.sqlite3` | Central bundle uses SQLite Online Backup API → `intelligence.sqlite` | Synthetic worker-volume fixture and isolated integrity/restore | Included in central bundle, but off-host copy not established | Local snapshot implementation exists; live data and independent copy NOT VERIFIED |
| X Collector PostgreSQL | Separate X Collector DB; optional local Compose volume `reply_pg`; Windows-local workflow/task helper | Hardened `x-collector/scripts/backup-windows.ps1` now requires a SHA-256 sidecar, publishes only after TOC validation, optionally copies archive + sidecar via Rclone and downloads both for byte comparison before pruning. | `.github/workflows/x-collector-ci.yml` creates a disposable DB, restores a custom-format archive, checks a marker row and rejects a truncated archive. It does not execute the Windows PowerShell helper. | Optional Windows Task Scheduler registration defaults to daily 03:00 **local time**. Rclone encryption is not enforced; remote and scheduler are operator configured and unverified. | Local archive path hardened; actual scheduled execution, encrypted off-host copy and live restore NOT VERIFIED |
| Telegram Collector PostgreSQL | External/local `DATABASE_URL`; no production Compose service identified | `tg-collector/scripts/backup.sh`; hardened in this change to use umask 077, mode 0700, temporary files, mandatory SHA-256 sidecar and atomic publication. Optional `TG_BACKUP_RCLONE_REMOTE` replication verifies copied bytes with `rclone check --download`. | `restore-check.sh` verifies the checksum, refuses non-empty targets, restores to an explicitly supplied disposable DB and reports key-table counts. CI performs full round-trip and corruption/missing-sidecar regressions. | No scheduler is installed by the repository. Rclone encryption is not inferred or enforced; an operator must configure and independently verify a `crypt` remote. | Stronger local/optional replication tooling; schedule, encrypted remote and real restore remain NOT VERIFIED |
| Node cross-source Intelligence PostgreSQL | `INTELLIGENCE_DATABASE_URL`; no production Compose service/physical target identified | No dedicated production backup script or scheduled backup workflow found | `.github/scripts/test-intelligence-pg-backup-restore.sh` is a synthetic CI archive/restore test only | No production off-host destination or schedule established | Production backup coverage NOT IMPLEMENTED / NOT VERIFIED |
| Memecoin Intelligence PostgreSQL | Separate production Compose; PostgreSQL 16 named volume `postgres_data` | No service-specific backup script/schedule found; not in central four-artifact bundle | Role-provisioning and migration CI are not backup/restore evidence. Existing-volume runbook explicitly requires encrypted off-host backup + isolated restore before cutover. | No independent copy, retention or schedule found in repository | Backup/restore operational gap; deployment volume is not proof of backup |
| Memecoin Redis | Separate Compose Redis 7, AOF enabled, named volume `redis_data` | Redis AOF persistence configured | No separate Redis snapshot/restore rehearsal found | No off-host replication or backup schedule found | AOF is node persistence, not an independent backup |
| Solana Subscription PostgreSQL | Separate production Compose; PostgreSQL 16 named volume `postgres_data` | No service-specific backup script/schedule found; not in central bundle | Role-provisioning and Prisma migration CI are not backup/restore evidence. Existing-volume runbook explicitly requires encrypted off-host backup + isolated restore before cutover. | No independent copy, retention or schedule found in repository | Backup/restore operational gap; deployment volume is not proof of backup |
| Solana Subscription Redis | Separate Compose Redis 7, AOF enabled, named volume `redis_data` | Redis AOF persistence configured | No separate Redis snapshot/restore rehearsal found | No off-host replication or backup schedule found | AOF is node persistence, not an independent backup |
| Telegram MiniApp SQLite | Prisma example `file:./dev.db`; demo/legacy User/Payment model | No production backup path found | No production restore path found | No schedule/off-host evidence | Deployment itself NOT ESTABLISHED; do not treat as production store without host evidence |
| Launcher Telegram bot SQLite | `data/telegram.db`, WAL; tasks/agents/user_settings | No central backup inclusion or dedicated backup script found | No restore rehearsal found | No schedule/off-host evidence | Backup coverage NOT ESTABLISHED; inspect whether this optional bot process is deployed |

## Findings and caveats

### X Collector

- The PowerShell helper is explicitly for a local Windows laptop. It writes custom-format dumps and validates archive TOC only.
- The Task Scheduler installer registers an optional daily task at 03:00 local time. It does not establish that the task is installed, enabled, succeeding or copied off-host.
- No SHA-256 sidecar, encryption, off-host copy or dedicated restore checker is implemented by this helper.
- The CI workflow creates its archive by calling `pg_dump` directly; it does **not** execute `backup-windows.ps1` or the Windows Task Scheduler helper. It is evidence for PostgreSQL archive readability and a disposable restore fixture only, not for the PowerShell helper itself, the scheduler or a real local database.

### Telegram Collector

- The backup script supports an optional Rclone destination. An arbitrary Rclone remote may be plaintext; a variable name or successful `rclone copy` is not proof of encryption.
- The hardening in this branch makes the archive/checksum pair mandatory and atomic, refuses missing checksum tooling, verifies copied bytes when Rclone is configured, and makes restore-check fail before target access on a missing or mismatched checksum.
- The repository does not install a recurring schedule. An operator must configure the scheduler, inspect last-successful run, validate remote encryption/retention and rehearse a restore from the remote copy.
- The CI restore fixture is synthetic and cannot prove that a real external `DATABASE_URL` is backed up.

### Node Intelligence, Memecoin and SolSub

- Node Intelligence is a separate PostgreSQL destination from Python Intelligence SQLite. The current source tree does not identify a production Compose target or dedicated backup schedule for `INTELLIGENCE_DATABASE_URL`; only a disposable PostgreSQL archive rehearsal is present.
- Memecoin and SolSub each define separate PostgreSQL 16 and Redis 7 volumes. Their role provisioning, migrations and app tests do not create a database backup.
- The existing `docs/operations/MEMECOIN_SOLSUB_DB_ROLE_CUTOVER.md` deliberately blocks an existing-volume role cutover until an encrypted off-host backup has been restored into an isolated PostgreSQL instance and object ownership has been inventoried. That gate remains an operator requirement.
- Redis `appendonly yes` improves persistence across process/container restart. It does not protect against host/volume loss, accidental deletion, corruption or ransomware. AOF/RDB export and restore policy must be separately designed and tested.

## Required remediation order

1. **Establish physical reality first.** For every candidate, record whether it is deployed; host/provider, Docker context, Compose project, container/image digest, volume ID, database name, authoritative writer, owner and live size. If it is not deployed, record NOT DEPLOYED rather than inventing a production instance.
2. **Node Intelligence PostgreSQL.** Assign the destination owner and backup identity; specify schedule, local staging, encryption, independent off-host destination, retention, alerting and isolated restore. Keep the target classified as not deployed until confirmed.
3. **Memecoin and SolSub PostgreSQL.** Before any existing-volume cutover or production activation, produce a per-database encrypted off-host dump, independently record its digest, restore it into an isolated PostgreSQL 16 target, compare migration ledger/schema/row counts, and attach evidence to the role-cutover ticket.
4. **Redis for Memecoin and SolSub.** Define whether BullMQ/derived state can be reconstructed or must be retained. For required state, test RDB/AOF snapshot export, off-host copy and restore; document replay and duplicate-delivery handling.
5. **X Collector.** Add a checksum sidecar and restore validation to the Windows-local helper; configure and verify a separately encrypted off-host destination and scheduled task. Record scheduler last-run result and test restore from the copied artifact.
6. **Telegram Collector.** Configure an actual scheduler and an independently audited Rclone crypt remote, verify remote archive and sidecar, and restore from the remote copy rather than only local staging.
7. **MiniApp / Telegram bot SQLite.** Confirm deployment and data ownership before designing backups. If deployed, use SQLite Online Backup API (not raw copy of an active WAL database), checksum, isolated integrity/row validation and off-host retention.
8. **Measure recovery.** For each deployed store, record newest recoverable committed-data timestamp and end-to-end application-ready restore time. CI duration and backup verification elapsed time are not production RPO/RTO.

## Evidence standard

A store is only marked **BACKUP VERIFIED** when all of the following are attached for the same source snapshot:

- actual physical host/provider and volume/database identity;
- last successful scheduled backup timestamp and artifact identity;
- SHA-256 recorded independently from the artifact;
- encryption configuration and off-host destination verified independently;
- retention and access controls inspected;
- restore from the off-host copy into an isolated target;
- schema/migration and application-relevant row/sample checks;
- application/worker readiness and required secret/identity recovery;
- measured per-store RPO and end-to-end RTO;
- named operator and independent reviewer sign-off.

No status in this document implies that production systems were accessed. All live deployment, backup, off-host and RPO/RTO facts remain UNKNOWN until authorized evidence is attached.
