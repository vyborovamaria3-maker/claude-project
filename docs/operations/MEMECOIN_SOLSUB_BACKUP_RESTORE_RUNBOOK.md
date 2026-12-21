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

## Prerequisites and operator inputs

Install and verify PostgreSQL 16 client tools, Docker Compose v2, `age`, and `rclone`. Confirm that the Rclone destination is independently controlled and that the age private identity is escrowed outside the source host.

Set these variables in the operator shell (not in a committed file):

- `AGE_RECIPIENT`: age public recipient for encryption.
- `RCLONE_REMOTE`: remote directory, preferably a dedicated restricted backup destination.
- `APP_DIR`: absolute project directory containing the relevant production Compose file.
- `COMPOSE_FILE`: absolute path to the exact production Compose file.
- `BACKUP_LABEL`: `memecoin` or `solsub`.

Use an explicit Compose project name matching the deployed project if it differs from the directory-derived default. Do not use `docker compose down`, `down -v`, volume deletion, or role-provisioning commands as part of backup verification.

## Create and publish one encrypted backup

Run this procedure separately for each store. Review the resolved Compose project and service identity before executing the dump.

```bash
set -Eeuo pipefail
umask 077

: "${AGE_RECIPIENT:?set AGE_RECIPIENT}"
: "${RCLONE_REMOTE:?set RCLONE_REMOTE}"
: "${APP_DIR:?set APP_DIR}"
: "${COMPOSE_FILE:?set COMPOSE_FILE}"
: "${BACKUP_LABEL:?set BACKUP_LABEL to memecoin or solsub}"

case "$BACKUP_LABEL" in
  memecoin|solsub) ;;
  *) echo "BACKUP_LABEL must be memecoin or solsub" >&2; exit 2 ;;
esac
command -v docker >/dev/null
command -v age >/dev/null
command -v rclone >/dev/null
command -v pg_restore >/dev/null
command -v sha256sum >/dev/null

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
artifact="${BACKUP_LABEL}-postgres-${stamp}.dump.age"

docker compose --project-directory "$APP_DIR" -f "$COMPOSE_FILE" ps postgres
# Stop here unless this is the expected source project and database.
docker compose --project-directory "$APP_DIR" -f "$COMPOSE_FILE" exec -T postgres sh -ec '
  : "${POSTGRES_USER:?missing POSTGRES_USER}"
  : "${POSTGRES_PASSWORD:?missing POSTGRES_PASSWORD}"
  : "${POSTGRES_DB:?missing POSTGRES_DB}"
  PGPASSWORD="$POSTGRES_PASSWORD" exec pg_dump \
    --host=127.0.0.1 --port=5432 \
    --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" \
    --format=custom
' > "$work/source.dump"

test -s "$work/source.dump"
pg_restore --list "$work/source.dump" > "$work/archive.list"

age --encrypt --recipient "$AGE_RECIPIENT" \
  --output "$work/$artifact.partial" "$work/source.dump"
test -s "$work/$artifact.partial"
digest="$(sha256sum "$work/$artifact.partial" | awk '{print $1}')"
printf '%s  %s\n' "$digest" "$artifact" > "$work/$artifact.sha256.partial"
mv -- "$work/$artifact.partial" "$work/$artifact"
mv -- "$work/$artifact.sha256.partial" "$work/$artifact.sha256"

# Upload both encrypted payload and checksum. Compare downloaded bytes;
# do not rely solely on remote-side hash support.
rclone copyto "$work/$artifact" "$RCLONE_REMOTE/$artifact"
rclone copyto "$work/$artifact.sha256" "$RCLONE_REMOTE/$artifact.sha256"
rclone copyto "$RCLONE_REMOTE/$artifact" "$work/remote-$artifact"
rclone copyto "$RCLONE_REMOTE/$artifact.sha256" "$work/remote-$artifact.sha256"
cmp -- "$work/$artifact" "$work/remote-$artifact"
cmp -- "$work/$artifact.sha256" "$work/remote-$artifact.sha256"

printf 'BACKUP_PUBLISHED label=%s artifact=%s sha256=%s remote=%s\n' \
  "$BACKUP_LABEL" "$artifact" "$digest" "$RCLONE_REMOTE"
```

The encrypted object and its sidecar are the published backup. The temporary plaintext dump is removed when the shell exits. The procedure intentionally does not prune prior backups. Configure retention only after the required retention period, legal holds, and at least one independently restored copy have been approved.

The checksum detects accidental corruption; age encryption protects confidentiality. A successful `rclone copyto` is not proof of encryption, immutability, access control, retention lock or recoverability.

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

## Redis is a separate recovery decision

Both Compose files configure Redis AOF on a separate `redis_data` named volume. AOF improves process/container persistence but is not an off-host backup. Before production activation, the service owner must decide which Redis keys are durable business state versus reconstructible cache/queue state. For BullMQ, document delayed/repeatable jobs, active jobs, retry state, deduplication keys and replay/duplicate-delivery behavior. If Redis data must survive host loss, design and rehearse a separate encrypted RDB/AOF export and isolated restore. Do not assume PostgreSQL backup covers Redis.

## Evidence required before removing the existing-volume cutover block

For **each** deployed store attach:

- physical host/provider, Docker context, Compose project, PostgreSQL image digest, named volume identity and database name;
- scheduled backup configuration and last successful run timestamp (the procedure above is manual and installs no schedule);
- exact off-host artifact name, independently recorded SHA-256 and byte-comparison result;
- age encryption recipient/key custody evidence and object-store access/retention controls;
- isolated PostgreSQL 16 restore log and restricted role-cutover inventory;
- reviewed object-owner transfer allowlist, migration/app/read-only/rollback rehearsal;
- application/worker readiness evidence and measured per-store RPO/RTO;
- named operator and independent reviewer sign-off.

Until these items exist for the same snapshot, status remains **NOT VERIFIED** and the existing-volume cutover gate in `MEMECOIN_SOLSUB_DB_ROLE_CUTOVER.md` remains in force.
