#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${TG_BACKUP_DIR:-./backups}"
RETENTION_DAYS="${TG_BACKUP_RETENTION_DAYS:-7}"
RCLONE_REMOTE="${TG_BACKUP_RCLONE_REMOTE:-}"

[[ "$RETENTION_DAYS" =~ ^[1-9][0-9]{0,3}$ ]] || {
  echo "TG_BACKUP_RETENTION_DAYS must be an integer from 1 to 9999" >&2
  exit 2
}
[[ ! -L "$BACKUP_DIR" ]] || {
  echo "Refusing a symlink backup directory" >&2
  exit 2
}
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
[[ -d "$BACKUP_DIR" && ! -L "$BACKUP_DIR" ]] || {
  echo "Backup path is not a real directory" >&2
  exit 1
}

command -v pg_dump >/dev/null 2>&1 || { echo "pg_dump is required" >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "pg_restore is required" >&2; exit 1; }
if command -v sha256sum >/dev/null 2>&1; then
  checksum_tool="sha256sum"
elif command -v shasum >/dev/null 2>&1; then
  checksum_tool="shasum"
else
  echo "sha256sum or shasum is required; refusing an unchecksummed backup" >&2
  exit 1
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$"
file="$BACKUP_DIR/tg-collector-$stamp.dump"
checksum_file="$file.sha256"
partial="$file.partial"
checksum_partial="$checksum_file.partial"
committed=0

cleanup() {
  rm -f -- "$partial" "$checksum_partial"
  if [[ "$committed" != 1 ]]; then
    rm -f -- "$file" "$checksum_file"
  fi
}
trap cleanup EXIT

echo "Creating PostgreSQL custom-format backup."
pg_dump --dbname="$DATABASE_URL" --format=custom --no-owner --no-acl --file="$partial"
[[ -s "$partial" ]] || { echo "Backup archive is empty" >&2; exit 1; }
pg_restore --list "$partial" >/dev/null

if [[ "$checksum_tool" == "sha256sum" ]]; then
  digest="$(sha256sum -- "$partial" | awk '{print $1}')"
else
  digest="$(shasum -a 256 -- "$partial" | awk '{print $1}')"
fi
[[ "$digest" =~ ^[0-9a-fA-F]{64}$ ]] || {
  echo "Could not compute a valid SHA-256 digest" >&2
  exit 1
}
printf '%s  %s\n' "$digest" "$(basename "$file")" > "$checksum_partial"

# Publish only after dump inspection and checksum generation both succeed.
mv -- "$partial" "$file"
mv -- "$checksum_partial" "$checksum_file"
committed=1

# Optional replication is only as secure as the configured rclone remote.
# Operators must use and independently verify an rclone crypt remote when
# encryption at rest is required; this script does not infer remote encryption.
if [[ -n "$RCLONE_REMOTE" ]]; then
  command -v rclone >/dev/null 2>&1 || {
    echo "TG_BACKUP_RCLONE_REMOTE is set but rclone is not installed" >&2
    exit 1
  }
  rclone copy "$file" "$RCLONE_REMOTE"
  rclone copy "$checksum_file" "$RCLONE_REMOTE"
  # Downloaded-byte comparison avoids relying on remote-side hash support.
  rclone check --download "$file" "$RCLONE_REMOTE"
  rclone check --download "$checksum_file" "$RCLONE_REMOTE"
fi

# Retain the newest local backups. Do not prune until any configured remote
# replication and byte comparison have completed successfully.
find "$BACKUP_DIR" -type f -name 'tg-collector-*.dump*' -mtime +"$RETENTION_DAYS" -delete

echo "TG_COLLECTOR_BACKUP_OK archive_created=true checksum_verified_locally=true remote_copy=$([[ -n "$RCLONE_REMOTE" ]] && echo configured || echo not_configured)"
