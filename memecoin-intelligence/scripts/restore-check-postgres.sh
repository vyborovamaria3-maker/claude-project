#!/usr/bin/env bash
set -euo pipefail
umask 077
archive="${1:?usage: restore-check.sh /path/to/archive.dump}"
[[ -f "$archive" && ! -L "$archive" ]] || { echo "Archive missing or symlink" >&2; exit 1; }
checksum="$archive.sha256"
[[ -f "$checksum" && ! -L "$checksum" ]] || { echo "Required checksum sidecar missing or symlink" >&2; exit 1; }
: "${RESTORE_CHECK_DATABASE_URL:?Set RESTORE_CHECK_DATABASE_URL to an EMPTY disposable PostgreSQL database}"

# Validate the bytes of this archive, not a filename supplied by the sidecar.
# A sidecar referring to another valid file must never authorize this restore.
IFS= read -r checksum_line < "$checksum" || { echo "Invalid checksum sidecar" >&2; exit 1; }
expected="${checksum_line%% *}"
[[ "$expected" =~ ^[0-9a-fA-F]{64}$ && "$checksum_line" == "$expected  $(basename -- "$archive")" && "$(wc -l < "$checksum")" == 1 ]] || {
  echo "Checksum sidecar must contain exactly this archive name" >&2; exit 1;
}
if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum -- "$archive" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then actual="$(shasum -a 256 -- "$archive" | awk '{print $1}')"
else echo "SHA-256 utility required" >&2; exit 1; fi
[[ "${actual,,}" == "${expected,,}" ]] || { echo "Archive checksum mismatch" >&2; exit 1; }
pg_restore --list "$archive" >/dev/null
# System TOAST relations are present even in a fresh database. Ignore system
# schemas, but reject user schemas, types, routines, extensions and LOs too.
existing="$(psql "$RESTORE_CHECK_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc "
  WITH user_schemas AS (
    SELECT oid, nspname FROM pg_namespace
    WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
  ), objects AS (
    SELECT oid FROM user_schemas WHERE nspname <> 'public'
    UNION ALL SELECT c.oid FROM pg_class c JOIN user_schemas n ON n.oid=c.relnamespace
    UNION ALL SELECT t.oid FROM pg_type t JOIN user_schemas n ON n.oid=t.typnamespace
    UNION ALL SELECT p.oid FROM pg_proc p JOIN user_schemas n ON n.oid=p.pronamespace
    UNION ALL SELECT oid FROM pg_extension WHERE extname <> 'plpgsql'
    UNION ALL SELECT oid FROM pg_largeobject_metadata
  ) SELECT count(*) FROM objects")"
[[ "$existing" == 0 ]] || { echo "Restore target is not empty ($existing user objects)" >&2; exit 1; }
pg_restore --dbname="$RESTORE_CHECK_DATABASE_URL" --no-owner --no-privileges --exit-on-error --single-transaction "$archive"
echo "DB_RESTORE_CHECK_OK checksum_verified=true target=disposable"
