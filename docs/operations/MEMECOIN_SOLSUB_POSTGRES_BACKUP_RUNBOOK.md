# Memecoin and SolSub PostgreSQL backup operations

**Scope:** PostgreSQL only. Redis AOF is not covered by these scripts.
**Safety:** never run a restore check against a production database. The restore checker intentionally writes to its target and requires an empty disposable database.

## Backup commands

Run from the service directory with PostgreSQL client tools installed and the service's database URL loaded into the process environment:

```bash
# Memecoin Intelligence
DATABASE_URL="$MEMECOIN_DATABASE_URL" bash scripts/backup-postgres.sh

# Solana Subscription Service
DATABASE_URL="$SOLSUB_DATABASE_URL" bash scripts/backup-postgres.sh
```

By default, each script writes to `./backups`, applies umask 077 and directory mode 0700, creates a custom-format PostgreSQL archive, checks its TOC with `pg_restore --list`, and publishes a mandatory SHA-256 sidecar. Local artifacts are ignored by Git.

Optional settings:

- `DB_BACKUP_DIR`: local staging directory (default `./backups`).
- `DB_BACKUP_RETENTION_DAYS`: local age-based retention in days (default 7).
- `DB_BACKUP_RCLONE_REMOTE`: optional Rclone destination. Both archive and sidecar are copied, then `rclone check --download` compares downloaded bytes before old local archives are pruned.

A configured Rclone remote is **not automatically encrypted**. When encryption at rest is required, operators must configure and independently verify an Rclone `crypt` remote, protect its configuration/key material separately, and verify remote access from the recovery environment. These scripts do not create a schedule or prove that a scheduled run succeeded.

## Isolated restore rehearsal

1. Provision a new, empty disposable PostgreSQL 16 database with an explicitly scoped restore identity.
2. Obtain the archive and matching `.sha256` sidecar from the off-host destination, not merely the local staging directory.
3. Set `RESTORE_CHECK_DATABASE_URL` to that disposable database.
4. Run the restore checker:

```bash
RESTORE_CHECK_DATABASE_URL="$DISPOSABLE_DATABASE_URL" \
  bash scripts/restore-check-postgres.sh /secure/path/service-backup.dump
```

The checker verifies the sidecar before connecting to the target, refuses a non-empty database, then restores in one transaction without applying original owners or privileges. After the rehearsal, destroy/recreate the disposable target using the approved process.

## What CI proves

The service CI workflows use disposable PostgreSQL 16 fixtures to test:
- archive creation and SHA-256 sidecar;
- successful isolated restore, marker-row equality and large-object byte equality;
- rejection of a byte-modified archive;
- rejection when the checksum sidecar is missing, symlinked, multiline or names another archive;
- refusal of a symlink archive and targets containing user schemas, types, routines or large objects;
- refusal to restore into a non-empty target.

CI does **not** prove a production schedule, off-host destination, encryption, retention policy, credential recovery, application readiness, or actual RPO/RTO. Those require operator evidence for the deployed host and a restore performed from the remote copy.

## Release gate for each deployed database

Do not mark a store recoverable until the operator records its actual host/volume/database identity, scheduled backup last-success timestamp, artifact digest, independent off-host copy, encryption and retention controls, successful isolated restore from that copy, application-specific validation, and measured end-to-end RPO/RTO. If the service is not deployed, record **NOT DEPLOYED** rather than inventing an instance.
