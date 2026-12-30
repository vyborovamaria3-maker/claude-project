#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [[ $# -ne 1 || "$1" == "-h" || "$1" == "--help" ]]; then
  cat >&2 <<'EOF'
Usage: redis-restore-check.sh ARCHIVE

Requires ARCHIVE.sha256. Encrypted .age archives also require AGE_IDENTITY_FILE.
The RDB is checked and loaded into a disposable Redis 7 container with
--network none, no published ports and no persistent volumes. The RDB is
mounted read-only from a temporary host directory.

Optionally set REDIS_RESTORE_CHECK_KEY and REDIS_RESTORE_CHECK_DB to assert that
a known key exists after restore.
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
for tool in sha256sum python3 docker id; do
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
CONTAINER="redis-restore-check-$(date -u +%s)-$$"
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
  RESTORE_ARCHIVE="$WORK/redis.rdb"
  age --decrypt --identity "$AGE_IDENTITY_FILE" --output "$RESTORE_ARCHIVE" "$ARCHIVE"
else
  RESTORE_ARCHIVE="$WORK/redis.rdb"
  cp -- "$ARCHIVE" "$RESTORE_ARCHIVE"
fi
[[ -s "$RESTORE_ARCHIVE" ]] || { echo "Redis RDB archive is empty" >&2; exit 1; }
chmod 0600 "$RESTORE_ARCHIVE"

RESTORE_IMAGE="${REDIS_RESTORE_IMAGE:-redis:7-alpine}"
[[ "$RESTORE_IMAGE" =~ ^redis:7([._-][A-Za-z0-9._-]+)?$ || "$RESTORE_IMAGE" =~ ^redis@sha256:[0-9a-fA-F]{64}$ ]] || {
  echo "REDIS_RESTORE_IMAGE must be an official Redis 7 tag or digest" >&2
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

HOST_UID="$(id -u)"
HOST_GID="$(id -g)"
docker run --rm --user "$HOST_UID:$HOST_GID" --network none \
  --mount "type=bind,src=$WORK,dst=/data,readonly" \
  "$RESTORE_IMAGE" redis-check-rdb /data/redis.rdb

docker run --detach --name "$CONTAINER" --user "$HOST_UID:$HOST_GID" --network none \
  --mount "type=bind,src=$WORK,dst=/data,readonly" \
  "$RESTORE_IMAGE" redis-server --dir /data --dbfilename redis.rdb \
  --save "" --appendonly no --pidfile "" --bind 127.0.0.1 --port 6379 >/dev/null

READY=0
for _ in $(seq 1 60); do
  if docker exec "$CONTAINER" redis-cli -h 127.0.0.1 -p 6379 ping 2>/dev/null | grep -q PONG; then
    READY=1
    break
  fi
  sleep 1
done
if [[ "$READY" -ne 1 ]]; then
  echo "Isolated Redis container did not become ready" >&2
  docker logs "$CONTAINER" >&2 || true
  exit 1
fi

read -r KEY_COUNT DB_COUNT < <(docker exec "$CONTAINER" redis-cli -h 127.0.0.1 --raw INFO keyspace | \
  awk -F '[=,]' '/^db[0-9]+:keys=/ { keys += $2; dbs += 1 } END { printf "%d %d\\n", keys, dbs }')
[[ "$KEY_COUNT" =~ ^[0-9]+$ && "$KEY_COUNT" -gt 0 ]] || {
  echo "Redis restore produced no keys" >&2
  exit 1
}
[[ "$DB_COUNT" =~ ^[0-9]+$ && "$DB_COUNT" -gt 0 ]] || {
  echo "Redis restore produced no populated logical databases" >&2
  exit 1
}

if [[ -n "${REDIS_RESTORE_CHECK_KEY:-}" ]]; then
  CHECK_DB="${REDIS_RESTORE_CHECK_DB:-0}"
  [[ "$CHECK_DB" =~ ^[0-9]+$ && "$CHECK_DB" -le 15 ]] || {
    echo "REDIS_RESTORE_CHECK_DB must be between 0 and 15" >&2
    exit 1
  }
  EXISTS="$(docker exec "$CONTAINER" redis-cli -h 127.0.0.1 -n "$CHECK_DB" --raw EXISTS "$REDIS_RESTORE_CHECK_KEY")"
  [[ "$EXISTS" == "1" ]] || {
    echo "Expected Redis key was not restored" >&2
    exit 1
  }
fi

echo "REDIS_RESTORE_CHECK_OK keys=$KEY_COUNT populated_dbs=$DB_COUNT image=$RESTORE_IMAGE target=isolated-network-none"
