#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

case "${1:-}" in
  memecoin-intelligence) component=memecoin; marker=Memecoin-backup-roundtrip ;;
  solana-subscription-service) component=solsub; marker=SolSub-backup-roundtrip ;;
  *) echo "Pass a supported component directory" >&2; exit 2 ;;
esac
root="$(cd -- "$(dirname -- "$0")/../.." && pwd)"
source_db="${component}_backup_ci"
restore_db="${source_db}_restore"
bootstrap=postgresql://backup_ci:backup_ci_only@127.0.0.1:5432/postgres
[[ "${DATABASE_URL:-}" == "${bootstrap%/postgres}/$source_db" &&
   "${RESTORE_CHECK_DATABASE_URL:-}" == "${bootstrap%/postgres}/$restore_db" ]] || {
  echo "This rehearsal requires its exact loopback fixture URLs" >&2; exit 2;
}
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export DB_BACKUP_DIR="$scratch/backups"
unset DB_BACKUP_RCLONE_REMOTE
export DB_BACKUP_RETENTION_DAYS=7

# These names live in an explicitly disposable CI PostgreSQL cluster. No DROP
# is used: a pre-existing database refuses the rehearsal instead of losing data.
psql "$bootstrap" -X -v ON_ERROR_STOP=1 -c "CREATE DATABASE $source_db" >/dev/null
psql "$bootstrap" -X -v ON_ERROR_STOP=1 -c "CREATE DATABASE $restore_db" >/dev/null
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "
  CREATE TABLE backup_contract_fixture(id integer PRIMARY KEY, marker text NOT NULL);
  INSERT INTO backup_contract_fixture VALUES (1, '$marker');
  SELECT lo_create(424242);
  SELECT lo_put(424242, 0, convert_to('fixture-large-object', 'UTF8'));
" >/dev/null
backup="$root/$1/scripts/backup-postgres.sh"
restore="$root/$1/scripts/restore-check-postgres.sh"
bash "$backup"
archive="$(find "$DB_BACKUP_DIR" -maxdepth 1 -type f -name "$component-postgres-*.dump" -print -quit)"
test -n "$archive" && test -s "$archive" && test -s "$archive.sha256"
if find "$DB_BACKUP_DIR" -type f -name '*.partial' -print -quit | grep -q .; then
  echo "Partial backup artifact remains" >&2; exit 1
fi
reject() {
  if bash "$restore" "$1" > "$scratch/rejected.log" 2>&1; then
    echo "Restore accepted forbidden case: $2" >&2; exit 1
  fi
  grep -Fq "$3" "$scratch/rejected.log" || { cat "$scratch/rejected.log" >&2; exit 1; }
}
corrupt="$DB_BACKUP_DIR/corrupt.dump"
cp "$archive" "$corrupt"
sed "s|$(basename "$archive")|corrupt.dump|" "$archive.sha256" > "$corrupt.sha256"
printf '\0' >> "$corrupt"
reject "$corrupt" corrupt 'Archive checksum mismatch'
# Point at a different, valid archive; the supplied archive must still fail.
cp "$archive.sha256" "$corrupt.sha256"
reject "$corrupt" wrong-filename 'Checksum sidecar must contain exactly this archive name'
printf '%s\n' "$(cat "$archive.sha256")" >> "$corrupt.sha256"
reject "$corrupt" multiple-lines 'Checksum sidecar must contain exactly this archive name'
mv "$archive.sha256" "$scratch/saved.sha256"
reject "$archive" missing-sidecar 'Required checksum sidecar missing or symlink'
ln -s "$scratch/saved.sha256" "$archive.sha256"
reject "$archive" symlink-sidecar 'Required checksum sidecar missing or symlink'
rm "$archive.sha256"
mv "$scratch/saved.sha256" "$archive.sha256"
ln -s "$archive" "$scratch/link.dump"
reject "$scratch/link.dump" symlink-archive 'Archive missing or symlink'

# A database with no tables can still contain user state.
for ddl in 'CREATE TYPE fixture_type AS ENUM ('"'fixture'"')' \
  'CREATE FUNCTION fixture_function() RETURNS integer LANGUAGE sql AS '"'SELECT 1'" \
  'SELECT lo_create(424243)' 'CREATE SCHEMA fixture_schema'; do
  psql "$RESTORE_CHECK_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "$ddl" >/dev/null
  reject "$archive" nonempty-target 'Restore target is not empty'
  case "$ddl" in
    'CREATE TYPE'*) cleanup='DROP TYPE fixture_type' ;;
    'CREATE FUNCTION'*) cleanup='DROP FUNCTION fixture_function()' ;;
    'SELECT lo_create'*) cleanup='SELECT lo_unlink(424243)' ;;
    *) cleanup='DROP SCHEMA fixture_schema' ;;
  esac
  psql "$RESTORE_CHECK_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "$cleanup" >/dev/null
done
bash "$restore" "$archive"
actual="$(psql "$RESTORE_CHECK_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc 'SELECT marker FROM backup_contract_fixture WHERE id=1')"
test "$actual" = "$marker"
actual="$(psql "$RESTORE_CHECK_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc "SELECT convert_from(lo_get(424242), 'UTF8')")"
test "$actual" = fixture-large-object
reject "$archive" restored-target 'Restore target is not empty'
echo "${component^^}_POSTGRES_BACKUP_RESTORE_CONTRACT_OK"
