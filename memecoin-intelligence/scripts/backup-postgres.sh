#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${DB_BACKUP_DIR:-./backups}"
RETENTION_DAYS="${DB_BACKUP_RETENTION_DAYS:-7}"
RCLONE_REMOTE="${DB_BACKUP_RCLONE_REMOTE:-}"

[[ "$RETENTION_DAYS" =~ ^[1-9][0-9]{0,3}$ ]] || { echo "DB_BACKUP_RETENTION_DAYS must be 1..9999" >&2; exit 2; }
[[ ! -L "$BACKUP_DIR" ]] || { echo "Refusing symlink backup directory" >&2; exit 2; }
command -v pg_dump >/dev/null 2>&1 || { echo "pg_dump required" >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "pg_restore required" >&2; exit 1; }
if [[ -n "$RCLONE_REMOTE" ]]; then command -v rclone >/dev/null 2>&1 || { echo "rclone required when DB_BACKUP_RCLONE_REMOTE is set" >&2; exit 1; }; fi
if command -v sha256sum >/dev/null 2>&1; then checksum_tool=sha256sum
elif command -v shasum >/dev/null 2>&1; then checksum_tool=shasum
else echo "SHA-256 utility required; refusing unchecksummed backup" >&2; exit 1; fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
[[ -d "$BACKUP_DIR" && ! -L "$BACKUP_DIR" ]] || { echo "Backup path is not a real directory" >&2; exit 1; }
stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$"
name="memecoin-postgres-$stamp.dump"
archive="$BACKUP_DIR/$name"
checksum="$archive.sha256"
partial="$archive.partial"
checksum_partial="$checksum.partial"
committed=0
cleanup() {
  rm -f -- "$partial" "$checksum_partial"
  if [[ "$committed" != 1 ]]; then rm -f -- "$archive" "$checksum"; fi
}
trap cleanup EXIT

pg_dump --dbname="$DATABASE_URL" --format=custom --no-owner --no-acl --file="$partial"
[[ -s "$partial" ]] || { echo "Backup archive is empty" >&2; exit 1; }
pg_restore --list "$partial" >/dev/null
if [[ "$checksum_tool" == sha256sum ]]; then digest="$(sha256sum -- "$partial" | awk '{print $1}')"
else digest="$(shasum -a 256 -- "$partial" | awk '{print $1}')"; fi
[[ "$digest" =~ ^[0-9a-fA-F]{64}$ ]] || { echo "Invalid SHA-256 digest" >&2; exit 1; }
printf '%s  %s\n' "$digest" "$name" > "$checksum_partial"
mv -- "$partial" "$archive"
mv -- "$checksum_partial" "$checksum"
committed=1

if [[ -n "$RCLONE_REMOTE" ]]; then
  rclone copy "$archive" "$RCLONE_REMOTE"
  rclone copy "$checksum" "$RCLONE_REMOTE"
  rclone check --download "$archive" "$RCLONE_REMOTE"
  rclone check --download "$checksum" "$RCLONE_REMOTE"
fi

find "$BACKUP_DIR" -type f -name 'memecoin-postgres-*.dump' -mtime +"$RETENTION_DAYS" -print0 |
while IFS= read -r -d '' old; do
  rm -f -- "$old" "$old.sha256"
done
echo "MEMECOIN_POSTGRES_BACKUP_OK archive=$name sha256=$digest remote_copy=$([[ -n "$RCLONE_REMOTE" ]] && echo verified || echo not_configured)"
