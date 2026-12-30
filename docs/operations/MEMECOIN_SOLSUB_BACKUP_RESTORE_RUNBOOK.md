# Memecoin / SolSub PostgreSQL encrypted backup and restore runbook

**Status:** operator procedure only. This document does not install a scheduler, access a production host, or prove that either database is deployed. Do not mark a store recoverable until the evidence gates below are completed for the same backup artifact.

Applies to:

- Memecoin Intelligence: `memecoin-intelligence/docker-compose.production.yml`, Compose service `postgres`, database default `memecoin`.
- Solana Subscription Service: `solana-subscription-service/docker-compose.prod.yml`, Compose service `postgres`, database default `solsub`.

The two projects have separate PostgreSQL 16 named volumes. Never infer one project's backup covers the other.

## Safety rules

1. Confirm the physical host, Docker context, Compose project name, source volume, database name and authoritative writer before running any command. Capture `docker context show`, `docker compose ... ps` and `docker volume ls` output in the change ticket.
2. Do not run the restore procedure against the source Compose project, its named volume, or a production endpoint. Restore only to a fresh isolated PostgreSQL 16 instance.
3. Require an age recipient and an independently managed off-host Rclone destination. The private age identity must be stored separately from both the source host and object storage.
4. Keep the temporary plaintext dump on a restricted filesystem only for the duration of encryption. The script below uses `umask 077` and removes the temporary work directory on exit.
5. Do not use `--no-owner` or `--no-acl` for the existing-volume role-cutover rehearsal. The archive must preserve original ownership and ACL metadata so the inventory reflects the source. This is intentionally different from portable application-only dumps.
6. Never export PostgreSQL role password hashes or commit secrets, `.env`, age identities, Rclone configuration, dumps or inventory output to Git.

## Prerequisites and backup identity

Install Docker Compose v2, `age`, `rclone`, and the repository scripts. The Compose-mode backup entrypoints run `pg_dump` inside the already-running PostgreSQL service, so they do not require a published host port or a host-side PostgreSQL client. Direct-URL mode (used by Node Intelligence) also requires host-side `pg_dump`, `pg_restore`, `psql`, Python 3 and `sha256sum`.

Create a distinct backup login for each database while connected as an authorized database administrator. Do not reuse the app, migrator, read-only, or bootstrap login. Before running the following psql snippet, load the new password from the secret manager into `BACKUP_ROLE_PASSWORD` (for example, from a mode-0600 mounted secret file). Example for Memecoin (use `solsub_backup` and database `solsub` for SolSub):

```sql
\set ON_ERROR_STOP on
\getenv backup_password BACKUP_ROLE_PASSWORD
CREATE ROLE memecoin_backup LOGIN
  PASSWORD :'backup_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
GRANT CONNECT ON DATABASE memecoin TO memecoin_backup;
GRANT pg_read_all_data TO memecoin_backup;
```

Store the role password in the operator secret manager. The script accepts it through `BACKUP_DATABASE_PASSWORD` and sends it to the PostgreSQL container over stdin; it is not placed in the Docker command arguments. The role has read access but is not a superuser. If row-level security or large objects prevent a complete dump, the backup must fail and the database owner must review the required additional privilege; do not silently bypass RLS.

Set these variables in the operator shell (not in a committed file):

- `BACKUP_DATABASE_USER`: `memecoin_backup` or `solsub_backup`.
- `BACKUP_DATABASE_PASSWORD`: retrieved from the approved secret manager.
- `AGE_RECIPIENT`: age public recipient for encryption.
- `RCLONE_REMOTE`: independently controlled remote directory.
- `BACKUP_DIR`: absolute, private local staging directory (mode 0700).

The service wrappers select the exact production Compose file and `postgres` service automatically. If the deployed Compose project uses a different project name or file location, override `COMPOSE_PROJECT_NAME`, `BACKUP_COMPOSE_PROJECT_DIR`, `BACKUP_COMPOSE_FILE`, and (only if needed) `BACKUP_COMPOSE_SERVICE` after verifying them against the host inventory.

## Create and publish one encrypted backup

Run each service separately. First inspect the selected Compose project, container and volume. Then run the matching command from its project directory:

```bash
# Memecoin
cd memecoin-intelligence
export BACKUP_DATABASE_USER=memecoin_backup
export BACKUP_DATABASE_PASSWORD="$(< /run/secrets/memecoin_backup_password)"
export AGE_RECIPIENT="<age-public-recipient>"
export RCLONE_REMOTE="<independently-managed-rclone-remote>"
export BACKUP_DIR="/var/backups/potapoff/memecoin"
ARCHIVE="$(npm run --silent db:backup)"
printf 'Created Memecoin archive: %s\n' "$ARCHIVE"

# SolSub: use a different role, staging directory and bundle.
cd ../solana-subscription-service
export BACKUP_DATABASE_USER=solsub_backup
export BACKUP_DATABASE_PASSWORD="$(< /run/secrets/solsub_backup_password)"
export BACKUP_DIR="/var/backups/potapoff/solsub"
ARCHIVE="$(npm run --silent db:backup)"
printf 'Created SolSub archive: %s\n' "$ARCHIVE"
```

The command creates a custom-format PostgreSQL archive, inspects its TOC, computes a SHA-256 sidecar, age-encrypts the archive before publication, uploads both objects, downloads both objects again and byte-compares them. It publishes the local bundle only after the required checks pass. It never prunes old backups. `RCLONE_REMOTE` is rejected unless `AGE_RECIPIENT` is set; the script does not infer that a plain Rclone remote is encrypted.

The script preserves object owner and ACL metadata in the archive, but it does not export cluster-global roles or password hashes. The local archive and sidecar are not proof that the remote account has immutability, access controls or retention lock. Verify those independently. For a reachable managed PostgreSQL endpoint (such as a separately provisioned Node Intelligence target), the shared script also supports direct mode using a secret-managed `BACKUP_DATABASE_URL`.

For Node cross-source Intelligence, which has no production Compose service identified in this repository, use the direct-URL entrypoint only after the physical target, PostgreSQL major version and backup identity are confirmed:

```bash
export BACKUP_DATABASE_URL="$(< /run/secrets/node_intelligence_backup_url)"
export BACKUP_DIR="/var/backups/potapoff/node-intelligence"
export AGE_RECIPIENT="<age-public-recipient>"
export RCLONE_REMOTE="<independently-managed-rclone-remote>"
ARCHIVE="$(npm --prefix intelligence run --silent backup:postgres)"
# Download that exact encrypted object and its .sha256 sidecar before running:
AGE_IDENTITY_FILE="/secure/path/to/age-identity" \
POSTGRES_RESTORE_IMAGE="postgres:16-alpine" \
  npm --prefix intelligence run --silent backup:postgres:verify -- "/private/restore-copy/node-intelligence.dump.age"
```

The example PostgreSQL image must be changed if the confirmed target uses a different major version. Do not treat this script or its CI fixture as proof that a Node Intelligence production database exists.

## Isolated restore check

Download the exact archive and sidecar from the remote destination into a private directory. For the bundle returned in `ARCHIVE`, the remote object directory is `$RCLONE_REMOTE/$(basename "$(dirname "$ARCHIVE")")`. Download both objects with `rclone copyto`, then verify the local sidecar before restoring. Example (run from the service project directory):

```bash
bundle="$(basename "$(dirname "$ARCHIVE")")"
file="$(basename "$ARCHIVE")"
restore_dir="/private/restore-copy"
install -d -m 0700 "$restore_dir"
rclone copyto "$RCLONE_REMOTE/$bundle/$file" "$restore_dir/$file"
rclone copyto "$RCLONE_REMOTE/$bundle/$file.sha256" "$restore_dir/$file.sha256"
(cd "$restore_dir" && sha256sum --check "$file.sha256")
```

Run the matching wrapper with the age identity stored outside the backup host:

```bash
export AGE_IDENTITY_FILE="/secure/path/to/age-identity"
export POSTGRES_RESTORE_IMAGE="postgres:16-alpine" # must match the source major version
npm run --silent db:backup:verify -- "/private/restore-copy/memecoin.dump.age"
```

The verifier checks that the sidecar names exactly the selected archive and that its digest matches, decrypts the archive, then restores it into a fresh disposable PostgreSQL container using `--network none`, no published ports and no persistent volumes. The container is removed on exit. Set `RESTORE_CHECK_SQL_FILE` to a reviewed SQL assertion file when a known application-level marker or schema invariant can be checked; it executes only in the disposable, network-isolated restore container.

The generic verifier intentionally uses `--no-owner --no-acl` for this data/schema smoke restore. It does **not** certify owner/ACL fidelity or satisfy the existing-volume role-cutover rehearsal below. For role-cutover, use the separate procedure that creates non-login role placeholders and restores the original owner/ACL metadata without `--no-owner` or `--no-acl`.

A local or synthetic restore does not prove that the off-host copy is durable or that the source is deployed. This script installs no scheduler and does not measure application-ready RTO or per-store RPO.

## Restore rehearsal from the off-host copy

Use a new isolated PostgreSQL 16 instance with network access restricted to the operator. Never point `RESTORE_DATABASE_URL` at the source production service. Store the age identity path and restore credentials in the operator's secret manager; do not put them in shell history or command output.

1. Download the exact artifact and sidecar from `RCLONE_REMOTE` into a restricted temporary directory.
2. Run `sha256sum -c <artifact>.sha256` from that directory.
3. Decrypt with `age --decrypt --identity "$AGE_IDENTITY_FILE" --output source.dump <artifact>.age`.
4. Run `pg_restore --list source.dump`; reject any checksum, decryption or archive-list failure.
5. For the role-cutover rehearsal, recreate the source's custom role names as non-login placeholders in the isolated target before restore. Use the source inventory to identify role names and memberships; do not copy password hashes. Do not use `pg_restore --no-owner` or `--no-acl` for this rehearsal.
6. Restore into a fresh empty database using a disposable PostgreSQL superuser and `pg_restore --exit-on-error --single-transaction --dbname=<isolated-target> source.dump`. Keep credentials out of command-line arguments; use a protected temporary `.pgpass` file or equivalent libpq secret mechanism with mode 0600.
7. Run `docs/operations/postgres-role-cutover-inventory.sql` against the isolated restore and retain the restricted output in the change ticket. Compare object owners, ACLs, role memberships, default privileges, extensions, RLS policies and security-definer routines against the source inventory.
8. Rehearse the reviewed per-object ownership allowlist, migration deployment, app-role DML, read-only role access, rollback and re-application. Do not run database-wide `REASSIGN OWNED`.
9. Measure restore duration through application/worker readiness, not just `pg_restore` completion. Record the newest committed-data timestamp represented by the backup.

A backup is **RESTORE VERIFIED** only when the off-host artifact itself has passed checksum, decryption, archive validation, isolated restore, ownership/schema checks and application-relevant data checks. CI fixtures do not satisfy this gate.

## Redis RDB backup and isolated restore

Memecoin, SolSub and the main Solana Launcher Compose stack use Redis 7 with AOF persistence and a separate named volume. AOF improves process/container persistence but is not an off-host backup. The shared RDB tooling now snapshots **all logical Redis databases** at one point in time, validates the RDB, writes a SHA-256 sidecar, optionally encrypts with age, and (when Rclone is configured) downloads both remote objects again and byte-compares them before publishing the local bundle.

The RDB does not include Redis server configuration, ACL users/passwords, replication topology or Compose secrets. Recreate those from the reviewed Compose configuration and secret manager. It does include keys and their Redis data structures/expiry metadata. The backup is a point-in-time snapshot, not an export of the AOF log.

Run the matching service wrapper with a secret-managed password. Rclone publication is rejected unless age encryption is enabled:

```bash
# Memecoin Redis
cd memecoin-intelligence
export REDIS_BACKUP_PASSWORD="$(< /run/secrets/memecoin_redis_password)"
export AGE_RECIPIENT="<age-public-recipient>"
export RCLONE_REMOTE="<independently-managed-rclone-remote>"
export BACKUP_DIR="/var/backups/potapoff/memecoin-redis"
ARCHIVE_MEMECOIN="$(npm run --silent db:redis:backup)"

# SolSub Redis: separate password, staging directory and bundle.
cd ../solana-subscription-service
export REDIS_BACKUP_PASSWORD="$(< /run/secrets/solsub_redis_password)"
export BACKUP_DIR="/var/backups/potapoff/solsub-redis"
ARCHIVE_SOLSUB="$(npm run --silent db:redis:backup)"

# Main Solana Launcher Redis, if that Compose stack is deployed.
cd ../solana-launcher
export REDIS_BACKUP_PASSWORD="$(< /run/secrets/launcher_redis_password)"
export BACKUP_DIR="/var/backups/potapoff/launcher-redis"
ARCHIVE_LAUNCHER="$(npm run --silent redis:backup)"
```

The wrappers select their production Compose file and `redis` service. They work without a published Redis host port. The password is passed to the container over stdin and exposed to `redis-cli` through `REDISCLI_AUTH`, not a command-line password argument. The temporary RDB file is created inside the Redis container's `/tmp`, checked with `redis-check-rdb`, streamed to the host and removed on normal exit.

Download the exact RDB and its sidecar from the remote bundle before restore. Select the corresponding `ARCHIVE_MEMECOIN`, `ARCHIVE_SOLSUB` or `ARCHIVE_LAUNCHER` value from the backup step and assign it to `ARCHIVE`. Run the restore command from that same service project directory. Use the same Redis 7 major version (default restore image: `redis:7-alpine`):

```bash
bundle="$(basename "$(dirname "$ARCHIVE")")"
file="$(basename "$ARCHIVE")"
restore_dir="/private/redis-restore-copy"
install -d -m 0700 "$restore_dir"
rclone copyto "$RCLONE_REMOTE/$bundle/$file" "$restore_dir/$file"
rclone copyto "$RCLONE_REMOTE/$bundle/$file.sha256" "$restore_dir/$file.sha256"
(cd "$restore_dir" && sha256sum --check "$file.sha256")

export AGE_IDENTITY_FILE="/secure/path/to/age-identity"
REDIS_RESTORE_CHECK_KEY="<known-non-secret-key-in-the-backup>" \
REDIS_RESTORE_CHECK_DB=0 \
  npm run --silent db:redis:backup:verify -- "$restore_dir/$file"
```

For the Launcher wrapper use `npm run --silent redis:backup:verify`; for SolSub run the same `db:redis:backup:verify` command from its project directory. The verifier validates the exact sidecar, decrypts age archives, checks the RDB, then loads it into a disposable Redis 7 container with `--network none`, no published ports, no persistent volume and a read-only bind mount of the temporary RDB. It verifies a non-empty keyspace and can assert one known key. The check container is removed on exit.

This is tooling and synthetic CI evidence only. No schedule, retention pruning, independent production object-store account or live Redis restore is installed or claimed. Before activation, the service owner must decide which Redis keys are durable business state versus reconstructible cache/queue state. For BullMQ, document delayed/repeatable jobs, active jobs, retry state, deduplication keys and replay/duplicate-delivery behavior. A Redis RDB does not replace a queue replay policy.

## Evidence required before removing the existing-volume cutover block

For **each** deployed store attach:

- physical host/provider, Docker context, Compose project, PostgreSQL image digest, named volume identity and database name;
- scheduled backup configuration and last successful run timestamp (the procedure above is manual and installs no schedule);
- exact off-host artifact name, independently recorded SHA-256 and byte-comparison result;
- age encryption recipient/key custody evidence and object-store access/retention controls;
- isolated PostgreSQL 16 restore log and restricted role-cutover inventory;\n- isolated Redis 7 RDB restore log, known-key assertion and evidence that ACL/configuration is reconstituted from reviewed configuration;\n- RabbitMQ durable-queue inventory and approved idempotent replay/reconciliation evidence where queued messages are durable business state;
- reviewed object-owner transfer allowlist, migration/app/read-only/rollback rehearsal;
- application/worker readiness evidence and measured per-store RPO/RTO;
- named operator and independent reviewer sign-off.

Until these items exist for the same snapshot, status remains **NOT VERIFIED** and the existing-volume cutover gate in `MEMECOIN_SOLSUB_DB_ROLE_CUTOVER.md` remains in force.
