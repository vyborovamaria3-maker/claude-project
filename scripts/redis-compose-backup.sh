#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

usage() {
  cat >&2 <<'EOF'
Usage: redis-compose-backup.sh --label LABEL

Required environment:
  REDIS_BACKUP_PASSWORD     Redis password; delivered to the container over stdin.
  BACKUP_COMPOSE_PROJECT_DIR
  BACKUP_COMPOSE_FILE
  BACKUP_COMPOSE_SERVICE    Defaults to redis.

Optional environment:
  REDIS_BACKUP_PORT         Redis port inside the container (default: 6379).
  BACKUP_DIR                Private local staging directory (default: ./backups).
  AGE_RECIPIENT             age public recipient; encrypts the RDB before publication.
  RCLONE_REMOTE             Rclone destination directory. Requires AGE_RECIPIENT.

The RDB snapshot includes all logical Redis databases at one point in time.
No retention pruning is performed.
EOF
}

LABEL=""
while (($#)); do
  case "$1" in
    --label)
      [[ $# -ge 2 ]] || { usage; exit 2; }
      LABEL="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

[[ "$LABEL" =~ ^[a-z0-9][a-z0-9_-]{0,40}$ ]] || {
  echo "A safe --label is required (lowercase letters, digits, _ and -)." >&2
  exit 2
}
: "${REDIS_BACKUP_PASSWORD:?REDIS_BACKUP_PASSWORD is required}"
export REDIS_BACKUP_PASSWORD
BACKUP_COMPOSE_PROJECT_DIR="${BACKUP_COMPOSE_PROJECT_DIR:-$PWD}"
BACKUP_COMPOSE_FILE="${BACKUP_COMPOSE_FILE:-$BACKUP_COMPOSE_PROJECT_DIR/docker-compose.yml}"
BACKUP_COMPOSE_SERVICE="${BACKUP_COMPOSE_SERVICE:-redis}"
REDIS_BACKUP_PORT="${REDIS_BACKUP_PORT:-6379}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
AGE_RECIPIENT="${AGE_RECIPIENT:-}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"

[[ "$REDIS_BACKUP_PORT" =~ ^[0-9]{1,5}$ ]] && ((REDIS_BACKUP_PORT > 0 && REDIS_BACKUP_PORT < 65536)) || {
  echo "REDIS_BACKUP_PORT must be between 1 and 65535" >&2
  exit 2
}
[[ -d "$BACKUP_COMPOSE_PROJECT_DIR" && -f "$BACKUP_COMPOSE_FILE" ]] || {
  echo "Compose project directory and file must exist" >&2
  exit 1
}
python3 - <<'PY'
import os
password = os.environ["REDIS_BACKUP_PASSWORD"]
if chr(10) in password or chr(13) in password:
    raise SystemExit("Newlines are not supported in REDIS_BACKUP_PASSWORD")
PY

for tool in docker sha256sum python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "$tool is required" >&2; exit 1; }
done
docker compose version >/dev/null
if [[ -n "$AGE_RECIPIENT" ]]; then
  command -v age >/dev/null 2>&1 || { echo "age is required when AGE_RECIPIENT is set" >&2; exit 1; }
fi
if [[ -n "$RCLONE_REMOTE" ]]; then
  [[ -n "$AGE_RECIPIENT" ]] || {
    echo "RCLONE_REMOTE requires AGE_RECIPIENT; refusing to upload a plaintext RDB." >&2
    exit 1
  }
  command -v rclone >/dev/null 2>&1 || { echo "rclone is required when RCLONE_REMOTE is set" >&2; exit 1; }
fi

if [[ -n "${DOCKER_HOST:-}" ]]; then
  case "$DOCKER_HOST" in
    unix://*|npipe://*) ;;
    *) echo "Refusing non-local DOCKER_HOST: $DOCKER_HOST" >&2; exit 1 ;;
  esac
fi
docker_context="$(docker context show)"
docker_endpoint="$(docker context inspect "$docker_context" --format '{{.Endpoints.docker.Host}}')"
case "$docker_endpoint" in
  unix://*|npipe://*) ;;
  *) echo "Refusing non-local Docker context endpoint: $docker_endpoint" >&2; exit 1 ;;
esac

compose_args=(--project-directory "$BACKUP_COMPOSE_PROJECT_DIR" -f "$BACKUP_COMPOSE_FILE")
mapfile -t compose_containers < <(docker compose "${compose_args[@]}" ps -q "$BACKUP_COMPOSE_SERVICE")
[[ "${#compose_containers[@]}" -eq 1 ]] || {
  echo "Expected exactly one running Compose container for service $BACKUP_COMPOSE_SERVICE" >&2
  exit 1
}
[[ "$(docker inspect --format '{{.State.Running}}' "${compose_containers[0]}")" == "true" ]] || {
  echo "Compose Redis service is not running" >&2
  exit 1
}

install -d -m 0700 "$BACKUP_DIR"
[[ -d "$BACKUP_DIR" && ! -L "$BACKUP_DIR" ]] || {
  echo "BACKUP_DIR must be a real directory, not a symlink" >&2
  exit 1
}
chmod 0700 "$BACKUP_DIR"
BACKUP_DIR="$(cd -- "$BACKUP_DIR" && pwd -P)"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BUNDLE_NAME="$LABEL-redis-$STAMP-$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"
FINAL_DIR="$BACKUP_DIR/$BUNDLE_NAME"
[[ ! -e "$FINAL_DIR" ]] || { echo "Backup destination already exists: $FINAL_DIR" >&2; exit 1; }
WORK="$(mktemp -d "$BACKUP_DIR/.incomplete-$BUNDLE_NAME.XXXXXX")"
cleanup() {
  if [[ -n "${WORK:-}" && -d "$WORK" ]]; then
    rm -rf -- "$WORK"
  fi
}
trap cleanup EXIT

PLAIN_ARCHIVE="$WORK/$LABEL.rdb"
redis_dump_command='
  set -eu
  IFS= read -r REDISCLI_AUTH || exit 1
  export REDISCLI_AUTH
  dump_file="/tmp/redis-backup-$$.rdb"
  test ! -e "$dump_file"
  trap "rm -f -- \"$dump_file\"" EXIT
  redis-cli -h 127.0.0.1 -p "$1" --rdb "$dump_file" >&2
  redis-check-rdb "$dump_file" >&2
  test -s "$dump_file"
  cat "$dump_file"
'
printf '%s\n' "$REDIS_BACKUP_PASSWORD" | docker compose "${compose_args[@]}" \
  exec -T "$BACKUP_COMPOSE_SERVICE" sh -ec "$redis_dump_command" sh "$REDIS_BACKUP_PORT" \
  > "$PLAIN_ARCHIVE"
[[ -s "$PLAIN_ARCHIVE" ]] || { echo "Redis produced an empty RDB archive" >&2; exit 1; }

RDB_VERSION="$(python3 - "$PLAIN_ARCHIVE" <<'PY'
import sys
with open(sys.argv[1], "rb") as handle:
    header = handle.read(9)
if len(header) != 9 or not header.startswith(b"REDIS") or not header[5:9].isdigit():
    raise SystemExit("Invalid Redis RDB header")
print(header[5:9].decode("ascii"))
PY
)"
REDIS_SERVER_VERSION="$(docker compose "${compose_args[@]}" exec -T "$BACKUP_COMPOSE_SERVICE" redis-server --version | tr -d '\r')"

if [[ -n "$AGE_RECIPIENT" ]]; then
  ARTIFACT_NAME="$LABEL.rdb.age"
  age --encrypt --recipient "$AGE_RECIPIENT" --output "$WORK/$ARTIFACT_NAME" "$PLAIN_ARCHIVE"
  [[ -s "$WORK/$ARTIFACT_NAME" ]] || { echo "age produced an empty encrypted RDB" >&2; exit 1; }
  rm -f -- "$PLAIN_ARCHIVE"
  ENCRYPTION="age"
else
  ARTIFACT_NAME="$LABEL.rdb"
  mv -- "$PLAIN_ARCHIVE" "$WORK/$ARTIFACT_NAME"
  ENCRYPTION="none"
fi

DIGEST="$(sha256sum -- "$WORK/$ARTIFACT_NAME" | awk '{print $1}')"
printf '%s  %s\n' "$DIGEST" "$ARTIFACT_NAME" > "$WORK/$ARTIFACT_NAME.sha256"
cat > "$WORK/metadata.txt" <<EOF
label=$LABEL
created_at_utc=$STAMP
redis_server_version=$REDIS_SERVER_VERSION
rdb_version=$RDB_VERSION
logical_databases=all
encryption=$ENCRYPTION
sha256=$DIGEST
EOF
chmod 0600 "$WORK/$ARTIFACT_NAME" "$WORK/$ARTIFACT_NAME.sha256" "$WORK/metadata.txt"

REMOTE_COPY="not_configured"
if [[ -n "$RCLONE_REMOTE" ]]; then
  REMOTE_DIR="${RCLONE_REMOTE%/}/$BUNDLE_NAME"
  VERIFY_DIR="$WORK/.remote-verify"
  install -d -m 0700 "$VERIFY_DIR"
  rclone mkdir "$REMOTE_DIR"
  rclone copyto "$WORK/$ARTIFACT_NAME" "$REMOTE_DIR/$ARTIFACT_NAME"
  rclone copyto "$WORK/$ARTIFACT_NAME.sha256" "$REMOTE_DIR/$ARTIFACT_NAME.sha256"
  rclone copyto "$REMOTE_DIR/$ARTIFACT_NAME" "$VERIFY_DIR/$ARTIFACT_NAME"
  rclone copyto "$REMOTE_DIR/$ARTIFACT_NAME.sha256" "$VERIFY_DIR/$ARTIFACT_NAME.sha256"
  cmp -- "$WORK/$ARTIFACT_NAME" "$VERIFY_DIR/$ARTIFACT_NAME"
  cmp -- "$WORK/$ARTIFACT_NAME.sha256" "$VERIFY_DIR/$ARTIFACT_NAME.sha256"
  rm -rf -- "$VERIFY_DIR"
  REMOTE_COPY="byte_verified"
fi

mv -T -- "$WORK" "$FINAL_DIR"
WORK=""
if [[ "$ENCRYPTION" == "none" ]]; then
  echo "WARNING: local Redis RDB is not encrypted; do not copy it to shared/off-host storage." >&2
fi
if [[ "$REMOTE_COPY" == "not_configured" ]]; then
  echo "WARNING: no remote copy was configured; this is a local Redis backup only." >&2
fi
echo "REDIS_BACKUP_OK label=$LABEL rdb_version=$RDB_VERSION encryption=$ENCRYPTION remote_copy=$REMOTE_COPY" >&2
printf '%s/%s\n' "$FINAL_DIR" "$ARTIFACT_NAME"
