#!/usr/bin/env bash
set -euo pipefail
umask 077
archive="${1:?usage: restore-check.sh /path/to/archive.dump}"
[[ -f "$archive" && ! -L "$archive" ]] || { echo "Archive missing or symlink" >&2; exit 1; }
checksum="$archive.sha256"
[[ -f "$checksum" && ! -L "$checksum" ]] || { echo "Required checksum sidecar missing or symlink" >&2; exit 1; }
: "${RESTORE_CHECK_DATABASE_URL:?Set RESTORE_CHECK_DATABASE_URL to an EMPTY disposable PostgreSQL database}"

if command -v sha256sum >/dev/null 2>&1; then (cd -- "$(dirname -- "$archive")" && sha256sum --check "$(basename -- "$checksum")")
elif command -v shasum >/dev/null 2>&1; then (cd -- "$(dirname -- "$archive")" && shasum -a 256 --check "$(basename -- "$checksum")")
else echo "SHA-256 utility required" >&2; exit 1; fi
pg_restore --list "$archive" >/dev/null
existing="$(psql "$RESTORE_CHECK_DATABASE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND c.relkind IN ('r','p','v','m','S')")"
[[ "$existing" == 0 ]] || { echo "Restore target is not empty ($existing user objects)" >&2; exit 1; }
pg_restore --dbname="$RESTORE_CHECK_DATABASE_URL" --no-owner --no-privileges --exit-on-error --single-transaction "$archive"
echo "DB_RESTORE_CHECK_OK checksum_verified=true target=disposable"
