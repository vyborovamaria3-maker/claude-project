# Independent-store backup coverage audit

**Audit date:** 2026-12-30  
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
| X Collector PostgreSQL | Separate X Collector DB; optional local Compose volume `reply_pg`; Windows-local workflow/task helper | `x-collector/scripts/backup-windows.ps1` runs custom-format `pg_dump`, validates the archive TOC, creates a mandatory SHA-256 sidecar and supports optional Rclone upload/download byte comparison before local retention (default 7). | `.github/workflows/x-collector-ci.yml` creates a disposable DB, restores a custom-format archive, checks a marker row and rejects a truncated archive | Optional Windows Task Scheduler registration defaults to daily 03:00 **local time**. Optional Rclone byte-copy is not encryption proof; a registered task is not proof it ran. | Code-level checksum/optional copy tooling and synthetic restore exist; encrypted off-host backup, schedule success and live restore NOT VERIFIED |
| Telegram Collector PostgreSQL | External/local `DATABASE_URL`; no production Compose service identified | `tg-collector/scripts/backup.sh`; uses umask 077, mode 0700, temporary files, mandatory SHA-256 sidecar and atomic publication. Optional `TG_BACKUP_RCLONE_REMOTE` replication verifies copied bytes with `rclone check --download`. | `restore-check.sh` verifies the checksum, refuses non-empty targets, restores to an explicitly supplied disposable DB and reports key-table counts. CI performs full round-trip and corruption/missing-sidecar regressions. | No scheduler is installed by the repository. Rclone encryption is not inferred or enforced; an operator must configure and independently verify a `crypt` remote. | Stronger local/optional replication tooling; schedule, encrypted remote and real restore remain NOT VERIFIED |
| Node cross-source Intelligence PostgreSQL | `INTELLIGENCE_DATABASE_URL`; no production Compose service/physical target identified | Shared `scripts/postgres-backup.sh` direct-URL mode; wrapper `intelligence/scripts/backup-postgres.sh`; mandatory SHA-256, optional age encryption + Rclone byte verification | `database-backup-restore-ci.yml` backs up a synthetic PG16 fixture, restores in a `--network none` container and runs a marker assertion | No production off-host destination, scheduler or physical target established | Code-level backup/restore tooling and synthetic test implemented; production target and recovery NOT VERIFIED |
| Memecoin Intelligence PostgreSQL | Separate production Compose; PostgreSQL 16 named volume `postgres_data` | Shared backup/restore scripts with Compose-mode wrapper; dedicated read-only backup identity documented; optional age encryption + Rclone byte verification | `database-backup-restore-ci.yml` tests direct-mode archive/isolated restore and a private-port Compose-mode backup fixture with marker assertion | No production schedule, independent storage account, retention policy or real restore evidence | Code-level tooling and synthetic restore implemented; off-host/live recovery NOT VERIFIED |
| Memecoin Redis | Separate Compose Redis 7, AOF enabled, named volume `redis_data` | Shared `scripts/redis-compose-backup.sh` via `memecoin-intelligence/scripts/backup-redis.sh`; all logical DBs, SHA-256, optional age + Rclone byte verification | `database-backup-restore-ci.yml` creates a private-port Redis 7 fixture, snapshots RDB, verifies remote bytes and restores with a marker-key assertion | No production schedule, independent storage account, retention policy or live restore evidence | Code-level RDB backup/restore and synthetic test implemented; off-host/live recovery NOT VERIFIED |
| Launcher Redis | Solana Launcher production Compose; Redis 7, AOF enabled, named volume `redis_data` | Shared `scripts/redis-compose-backup.sh` via `solana-launcher/scripts/backup-redis.sh`; all logical DBs, SHA-256, optional age + Rclone byte verification | Synthetic Redis 7 private-port fixture exercises the shared snapshot and isolated restore verifier | No production schedule, independent storage account, retention policy or live restore evidence | Code-level RDB backup/restore and synthetic test implemented; off-host/live recovery NOT VERIFIED |
| Launcher RabbitMQ and periodic state | Production Compose declares `rabbitmq:3-management-alpine` and `rabbitmq-data`; periodic intent/completion now lives in product PostgreSQL | Durable queue/messages plus a PostgreSQL-fenced outbox for all seven periodic operations; no irreducible-message archive helper | Owned broker restart, worker/Beat replacement, duplicate delivery and lost-queue reconstruction passed against real RabbitMQ/Redis/PostgreSQL | No production off-host backup or schedule evidence | Fixture application recovery verified; independent production restore, arbitrary delayed work and RPO/RTO NOT VERIFIED |
| Solana Subscription PostgreSQL | Separate production Compose; PostgreSQL 16 named volume `postgres_data` | Shared backup/restore scripts with SolSub Compose-mode wrapper; dedicated read-only backup identity documented; optional age encryption + Rclone byte verification | `database-backup-restore-ci.yml` tests encrypted archive, byte-verified copy and isolated PG16 restore with marker assertion | No production schedule, independent storage account, retention policy or real restore evidence | Code-level tooling and synthetic restore implemented; off-host/live recovery NOT VERIFIED |
| Solana Subscription Redis | Separate Compose Redis 7, AOF enabled, named volume `redis_data` | Shared `scripts/redis-compose-backup.sh` via `solana-subscription-service/scripts/backup-redis.sh`; all logical DBs, SHA-256, optional age + Rclone byte verification | Synthetic Redis 7 private-port fixture exercises the same shared snapshot and isolated restore verifier | No production schedule, independent storage account, retention policy or live restore evidence | Code-level RDB backup/restore and synthetic test implemented; off-host/live recovery NOT VERIFIED |
| Telegram MiniApp SQLite | Prisma example `file:./dev.db`; demo/legacy User/Payment model | No production backup path found | No production restore path found | No schedule/off-host evidence | Deployment itself NOT ESTABLISHED; do not treat as production store without host evidence |
| Launcher Telegram bot SQLite | `data/telegram.db`, WAL; tasks/agents/user_settings | No central backup inclusion or dedicated backup script found | No restore rehearsal found | No schedule/off-host evidence | Backup coverage NOT ESTABLISHED; inspect whether this optional bot process is deployed |

## Findings and caveats

### X Collector

- The PowerShell helper is explicitly for a local Windows laptop. It writes custom-format dumps, validates archive TOC, creates a SHA-256 sidecar and can byte-verify optional Rclone copies.
- The Task Scheduler installer registers an optional daily task at 03:00 local time. It does not establish that the task is installed, enabled, succeeding or copied off-host.
- A SHA-256 sidecar is now implemented. Encryption still depends on an independently verified Rclone crypt remote; the helper does not run an isolated restore itself.
- The CI workflow creates its archive by calling `pg_dump` directly; it does **not** execute `backup-windows.ps1` or the Windows Task Scheduler helper. It is evidence for PostgreSQL archive readability and a disposable restore fixture only, not for the PowerShell helper itself, the scheduler or a real local database.

### Telegram Collector

- The backup script supports an optional Rclone destination. An arbitrary Rclone remote may be plaintext; a variable name or successful `rclone copy` is not proof of encryption.
- The archive/checksum pair is mandatory and atomically published; missing checksum tooling, missing sidecars and mismatched copied bytes fail closed. Restore-check verifies the selected archive before inspecting the target and refuses non-empty restore targets.
- The repository does not install a recurring schedule. An operator must configure the scheduler, inspect last-successful run, validate remote encryption/retention and rehearse a restore from the remote copy.
- The CI restore fixture is synthetic and cannot prove that a real external `DATABASE_URL` is backed up.

### Node Intelligence, Memecoin and SolSub

- Node Intelligence is a separate PostgreSQL destination from Python Intelligence SQLite. A shared direct-URL backup and isolated restore tool now exists, and CI exercises it against a synthetic PostgreSQL 16 database. The source tree still does not identify a production Compose target, physical destination or backup schedule for `INTELLIGENCE_DATABASE_URL`.
- Memecoin and SolSub each define separate PostgreSQL 16 and Redis 7 volumes. New service wrappers call a shared PostgreSQL backup/restore implementation; CI tests encrypted archive handling, local Rclone byte verification, isolated restore and the Compose mode without a published DB port. These are synthetic fixtures, not production backup runs.
- The existing `docs/operations/MEMECOIN_SOLSUB_DB_ROLE_CUTOVER.md` deliberately blocks an existing-volume role cutover until an encrypted off-host backup has been restored into an isolated PostgreSQL instance and object ownership has been inventoried. That gate remains an operator requirement.
- Redis `appendonly yes` improves persistence across process/container restart. It does not protect against host/volume loss, accidental deletion, corruption or ransomware. Shared RDB snapshot/restore tooling now exists for Launcher, Memecoin and SolSub; it captures all logical DBs, optionally age-encrypts and byte-verifies Rclone copies, and restores in an isolated Redis 7 container. CI exercises a synthetic private-port Redis fixture only. It does not back up Redis configuration, ACL users, replication topology or production secret material; no schedule or live restore is established.

## Required remediation order

1. **Establish physical reality first.** For every candidate, record whether it is deployed; host/provider, Docker context, Compose project, container/image digest, volume ID, database name, authoritative writer, owner and live size. If it is not deployed, record NOT DEPLOYED rather than inventing a production instance.
2. **Node Intelligence PostgreSQL.** The direct-URL backup helper and synthetic CI restore now exist. Confirm the destination owner, physical target, PostgreSQL major version and backup identity; then specify schedule, local staging, encryption, independent off-host destination, retention, alerting and application-ready restore. Keep the target classified as not deployed until confirmed.
3. **Memecoin and SolSub PostgreSQL.** The service wrappers and synthetic CI coverage now exist. Before any existing-volume cutover or production activation, provision separate read-only backup identities, produce a per-database encrypted off-host dump, independently record its digest, restore it into an isolated PostgreSQL 16 target, compare migration ledger/schema/row counts, and attach evidence to the role-cutover ticket.
4. **Redis for Launcher, Memecoin and SolSub.** The shared RDB tooling and synthetic private-port restore test now exist. Confirm each deployed Redis target, provision its secret-managed backup password, configure age recipient and independent off-host storage, schedule and alert on backups, and perform a real restore. Define whether BullMQ/derived state can be reconstructed or must be retained; document replay and duplicate-delivery handling.
5. **RabbitMQ.** The seven periodic operations are now reconstructible through the PostgreSQL ledger and have actual duplicate/recovery tests. Back up that ledger consistently with its business tables. Confirm every external runtime producer before sign-off. Export definitions separately and qualify irreducible/delayed messages through a supported consistent procedure; definitions are not a message backup. See [periodic recovery](PERIODIC_OUTBOX_RECOVERY.md).
6. **X Collector.** Confirm the checksum sidecar and optional Rclone copy are active on the Windows host; configure and verify a separately encrypted off-host destination, scheduled task and isolated restore from the copied artifact. Record scheduler last-run result.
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
