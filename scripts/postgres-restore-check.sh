#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [[ $# -ne 1 || "$1" == "-h" || "$1" == "--help" ]]; then
  cat >&2 <<'EOF'
Usage: postgres-restore-check.sh ARCHIVE

Requires ARCHIVE.sha256. Encrypted .age archives also require AGE_IDENTITY_FILE.
The archive is restored into a new matching-major PostgreSQL container (default 16) with --network none,
no published ports and no persistent volumes. The target is always disposable.
Optionally set RESTORE_CHECK_SQL_FILE to a reviewed SQL assertion file; it runs only inside the disposable isolated restore container.
POSTGRES_RESTORE_IMAGE selects the matching official PostgreSQL image (default:
postgres:16-alpine); use the source database's major version.

This checks archive integrity and schema/data restoration. It deliberately
restores with --no-owner/--no-acl; it does not certify role, owner or ACL
recovery, application readiness, off-host durability, RPO or RTO.
EOF
  [[ $# -eq 1 ]] && exit 0
  exit 2
fi

ARCHIVE="$1"
[[ -f "$ARCHIVE" && ! -L "$ARCHIVE" ]] || { echo "Archive must be a regular non-symlink file" >&2; exit 1; }
ARCHIVE_DIR="$(cd -- "$(dirname -- "$ARCHIVE")" && pwd -P)"
ARCHIVE="$ARCHIVE_DIR/$(basename -- "$ARCHIVE")"
CHECKSUM="$ARCHIVE.sha256"
[[ -f "$CHECKSUM" && ! -L "$CHECKSUM" ]] || { echo "Required SHA-256 sidecar is missing" >&2; exit 1; }
for tool in sha256sum python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "$tool is required" >&2; exit 1; }
done
python3 - "$CHECKSUM" "$(basename -- "$ARCHIVE")" <<'PY'
import re
import sys
from pathlib import Path

lines = Path(sys.argv[1]).read_text(encoding="utf-8").splitlines()
if len(lines) != 1:
    raise SystemExit("SHA-256 sidecar must contain exactly one entry")
parts = lines[0].split(maxsplit=1)
if len(parts) != 2 or not re.fullmatch(r"[0-9a-fA-F]{64}", parts[0]):
    raise SystemExit("SHA-256 sidecar has an invalid digest entry")
if parts[1].lstrip("*") != sys.argv[2]:
    raise SystemExit("SHA-256 sidecar must name exactly the selected archive")
PY
(
  cd -- "$ARCHIVE_DIR"
  sha256sum --check -- "$(basename -- "$CHECKSUM")"
)

WORK="$(mktemp -d)"
CONTAINER="postgres-restore-check-$(date -u +%s)-$$"
cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  if [[ -n "${WORK:-}" && -d "$WORK" ]]; then
    rm -rf -- "$WORK"
  fi
}
trap cleanup EXIT

RESTORE_ARCHIVE="$ARCHIVE"
if [[ "$ARCHIVE" == *.age ]]; then
  : "${AGE_IDENTITY_FILE:?AGE_IDENTITY_FILE is required for encrypted archives}"
  [[ -f "$AGE_IDENTITY_FILE" && ! -L "$AGE_IDENTITY_FILE" ]] || {
    echo "AGE_IDENTITY_FILE must be a regular non-symlink file" >&2
    exit 1
  }
  python3 - "$AGE_IDENTITY_FILE" <<'PY'
import os
import sys
mode = os.stat(sys.argv[1]).st_mode & 0o777
if mode & 0o077:
    raise SystemExit("AGE_IDENTITY_FILE permissions must not grant group/other access (use chmod 600)")
PY
  command -v age >/dev/null 2>&1 || { echo "age is required to decrypt this archive" >&2; exit 1; }
  RESTORE_ARCHIVE="$WORK/restore.dump"
  age --decrypt --identity "$AGE_IDENTITY_FILE" --output "$RESTORE_ARCHIVE" "$ARCHIVE"
  [[ -s "$RESTORE_ARCHIVE" ]] || { echo "Decrypted PostgreSQL archive is empty" >&2; exit 1; }
fi

command -v docker >/dev/null 2>&1 || { echo "docker is required" >&2; exit 1; }
RESTORE_IMAGE="${POSTGRES_RESTORE_IMAGE:-postgres:16-alpine}"
[[ "$RESTORE_IMAGE" =~ ^postgres(:[0-9][A-Za-z0-9._-]*|@sha256:[0-9a-fA-F]{64})$ ]] || {
  echo "POSTGRES_RESTORE_IMAGE must be an official postgres tag or digest" >&2
  exit 1
}
if [[ -n "${DOCKER_HOST:-}" ]]; then
  case "$DOCKER_HOST" in
    unix://*|npipe://*) ;;
    *) echo "Refusing non-local DOCKER_HOST: $DOCKER_HOST" >&2; exit 1 ;;
  esac
fi
DOCKER_CONTEXT="$(docker context show)"
DOCKER_ENDPOINT="$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')"
case "$DOCKER_ENDPOINT" in
  unix://*|npipe://*) ;;
  *) echo "Refusing non-local Docker context endpoint: $DOCKER_ENDPOINT" >&2; exit 1 ;;
esac
docker info >/dev/null

docker run --detach --name "$CONTAINER" --network none \
  --env POSTGRES_HOST_AUTH_METHOD=trust "$RESTORE_IMAGE" >/dev/null

READY=0
for _ in $(seq 1 60); do
  if docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done
if [[ "$READY" -ne 1 ]]; then
  echo "Isolated PostgreSQL restore container ($RESTORE_IMAGE) did not become ready" >&2
  docker logs "$CONTAINER" >&2 || true
  exit 1
fi

docker exec "$CONTAINER" createdb -h 127.0.0.1 -U postgres restore_check
docker exec -i "$CONTAINER" pg_restore --list < "$RESTORE_ARCHIVE" >/dev/null
docker exec -i "$CONTAINER" pg_restore -h 127.0.0.1 -U postgres \
  --dbname=restore_check --no-owner --no-acl --exit-on-error --single-transaction \
  < "$RESTORE_ARCHIVE"

TABLE_COUNT="$(docker exec "$CONTAINER" psql -X -h 127.0.0.1 -U postgres -d restore_check \
  -Atq -v ON_ERROR_STOP=1 -c \
  "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")"
SCHEMA_COUNT="$(docker exec "$CONTAINER" psql -X -h 127.0.0.1 -U postgres -d restore_check \
  -Atq -v ON_ERROR_STOP=1 -c \
  "SELECT count(*) FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'")"
[[ "$TABLE_COUNT" =~ ^[0-9]+$ && "$TABLE_COUNT" -gt 0 ]] || {
  echo "Restore produced no user tables" >&2
  exit 1
}
[[ "$SCHEMA_COUNT" =~ ^[0-9]+$ && "$SCHEMA_COUNT" -gt 0 ]] || {
  echo "Restore produced no user schemas" >&2
  exit 1
}

if [[ -n "${RESTORE_CHECK_SQL_FILE:-}" ]]; then
  [[ -f "$RESTORE_CHECK_SQL_FILE" && ! -L "$RESTORE_CHECK_SQL_FILE" ]] || {
    echo "RESTORE_CHECK_SQL_FILE must be a regular non-symlink file" >&2
    exit 1
  }
  docker exec -i "$CONTAINER" psql -X -h 127.0.0.1 -U postgres -d restore_check \
    -v ON_ERROR_STOP=1 -f - < "$RESTORE_CHECK_SQL_FILE"
fi

echo "POSTGRES_RESTORE_CHECK_OK tables=$TABLE_COUNT schemas=$SCHEMA_COUNT image=$RESTORE_IMAGE target=isolated-network-none owner_acl=not_checked"
