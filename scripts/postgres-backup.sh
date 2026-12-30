#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

usage() {
  cat >&2 <<'EOF'
Usage: postgres-backup.sh --label LABEL

Use exactly one connection mode:

  Direct PostgreSQL:
    BACKUP_DATABASE_URL  PostgreSQL URI for a read-authorized backup identity.

  Existing Compose service (when PostgreSQL has no published host port):
    BACKUP_DATABASE_USER      Read-authorized PostgreSQL login.
    BACKUP_DATABASE_PASSWORD  Login password; sent to the container over stdin.
    BACKUP_COMPOSE_PROJECT_DIR
    BACKUP_COMPOSE_FILE
    BACKUP_COMPOSE_SERVICE    Defaults to postgres.

Optional environment:
  BACKUP_DIR           Destination directory (default: ./backups).
  AGE_RECIPIENT        age public recipient; encrypts the archive before publication.
  RCLONE_REMOTE        Rclone destination directory. Requires AGE_RECIPIENT.
  PGSSLMODE            libpq SSL mode override for direct mode.

The archive preserves PostgreSQL object owners and ACL metadata. It does not
include cluster-global roles, server configuration, or application secrets.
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
BACKUP_DATABASE_URL="${BACKUP_DATABASE_URL:-}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
AGE_RECIPIENT="${AGE_RECIPIENT:-}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"

for tool in sha256sum python3; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "$tool is required" >&2
    exit 1
  }
done

if [[ -n "$BACKUP_DATABASE_URL" ]]; then
  BACKUP_MODE="direct"
  for tool in pg_dump pg_restore psql; do
    command -v "$tool" >/dev/null 2>&1 || { echo "$tool is required for direct mode" >&2; exit 1; }
  done
else
  BACKUP_MODE="compose"
  : "${BACKUP_DATABASE_USER:?Set BACKUP_DATABASE_USER for Compose mode}"
  : "${BACKUP_DATABASE_PASSWORD:?Set BACKUP_DATABASE_PASSWORD for Compose mode}"
  [[ "$BACKUP_DATABASE_USER" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || {
    echo "BACKUP_DATABASE_USER must be a simple PostgreSQL role name" >&2
    exit 1
  }
  BACKUP_COMPOSE_PROJECT_DIR="${BACKUP_COMPOSE_PROJECT_DIR:-$PWD}"
  BACKUP_COMPOSE_FILE="${BACKUP_COMPOSE_FILE:-$BACKUP_COMPOSE_PROJECT_DIR/docker-compose.yml}"
  BACKUP_COMPOSE_SERVICE="${BACKUP_COMPOSE_SERVICE:-postgres}"
  [[ -d "$BACKUP_COMPOSE_PROJECT_DIR" && -f "$BACKUP_COMPOSE_FILE" ]] || {
    echo "Compose project directory and file must exist" >&2
    exit 1
  }
  python3 - <<'PY'
import os
password = os.environ["BACKUP_DATABASE_PASSWORD"]
if chr(10) in password or chr(13) in password:
    raise SystemExit("Newlines are not supported in BACKUP_DATABASE_PASSWORD")
PY
  command -v docker >/dev/null 2>&1 || { echo "docker is required for Compose mode" >&2; exit 1; }
  docker compose version >/dev/null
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
    echo "Compose PostgreSQL service is not running" >&2
    exit 1
  }
fi

if [[ -n "$RCLONE_REMOTE" && -z "$AGE_RECIPIENT" ]]; then
  echo "RCLONE_REMOTE requires AGE_RECIPIENT; refusing to upload a plaintext backup." >&2
  exit 1
fi
if [[ -n "$AGE_RECIPIENT" ]]; then
  command -v age >/dev/null 2>&1 || { echo "age is required when AGE_RECIPIENT is set" >&2; exit 1; }
fi
if [[ -n "$RCLONE_REMOTE" ]]; then
  command -v rclone >/dev/null 2>&1 || { echo "rclone is required when RCLONE_REMOTE is set" >&2; exit 1; }
fi

install -d -m 0700 "$BACKUP_DIR"
[[ -d "$BACKUP_DIR" && ! -L "$BACKUP_DIR" ]] || {
  echo "BACKUP_DIR must be a real directory, not a symlink" >&2
  exit 1
}
chmod 0700 "$BACKUP_DIR"
BACKUP_DIR="$(cd -- "$BACKUP_DIR" && pwd -P)"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BUNDLE_NAME="$LABEL-postgres-$STAMP"
FINAL_DIR="$BACKUP_DIR/$BUNDLE_NAME"
[[ ! -e "$FINAL_DIR" ]] || { echo "Backup destination already exists: $FINAL_DIR" >&2; exit 1; }
WORK="$(mktemp -d "$BACKUP_DIR/.incomplete-$BUNDLE_NAME.XXXXXX")"
cleanup() {
  if [[ -n "${WORK:-}" && -d "$WORK" ]]; then
    rm -rf -- "$WORK"
  fi
}
trap cleanup EXIT

if [[ "$BACKUP_MODE" == "direct" ]]; then
PGPASS_FILE="$WORK/.pgpass"
CONNECTION_FILE="$WORK/.connection"
python3 - "$PGPASS_FILE" "$CONNECTION_FILE" <<'PY'
import os
import sys
from urllib.parse import parse_qs, unquote, urlsplit

url = os.environ.get("BACKUP_DATABASE_URL", "")
parts = urlsplit(url)
if parts.scheme not in {"postgres", "postgresql"}:
    raise SystemExit("BACKUP_DATABASE_URL must use postgres:// or postgresql://")
if not parts.hostname or not parts.username or parts.password is None:
    raise SystemExit("BACKUP_DATABASE_URL must include host, username and password")
database = unquote(parts.path.lstrip("/"))
if not database or parts.fragment:
    raise SystemExit("BACKUP_DATABASE_URL must include a database and no fragment")
query = parse_qs(parts.query, keep_blank_values=True, strict_parsing=False)
allowed = {
    "schema", "sslmode", "sslrootcert", "sslcert", "sslkey", "sslcrl",
    "connect_timeout", "application_name", "target_session_attrs",
}
unknown = set(query) - allowed
if unknown:
    raise SystemExit("Unsupported PostgreSQL URI option(s): " + ", ".join(sorted(unknown)))
if any(len(values) != 1 for values in query.values()):
    raise SystemExit("Duplicate PostgreSQL URI options are not supported")

host = parts.hostname
if ":" in host and not host.startswith("["):
    host = f"[{host}]"
port = str(parts.port or 5432)
user = unquote(parts.username)
password = unquote(parts.password)
if any("\n" in item or "\r" in item for item in (host, database, user, password)):
    raise SystemExit("Newlines are not supported in PostgreSQL connection fields")

def pgpass_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace(":", "\\:")

with open(sys.argv[1], "w", encoding="utf-8") as handle:
    handle.write(":".join(pgpass_escape(v) for v in (host, port, database, user, password)) + "\n")
os.chmod(sys.argv[1], 0o600)

settings = [
    host, port, database, user,
    query.get("sslmode", [""])[0],
    query.get("sslrootcert", [""])[0],
    query.get("sslcert", [""])[0],
    query.get("sslkey", [""])[0],
    query.get("sslcrl", [""])[0],
    query.get("connect_timeout", [""])[0],
    query.get("application_name", [""])[0],
    query.get("target_session_attrs", [""])[0],
]
with open(sys.argv[2], "wb") as handle:
    handle.write(b"\0".join(value.encode() for value in settings) + b"\0")
PY

mapfile -d '' -t PG_SETTINGS < "$CONNECTION_FILE"
[[ "${#PG_SETTINGS[@]}" -eq 12 ]] || { echo "Could not parse PostgreSQL connection settings" >&2; exit 1; }
export PGHOST="${PG_SETTINGS[0]}"
export PGPORT="${PG_SETTINGS[1]}"
export PGDATABASE="${PG_SETTINGS[2]}"
export PGUSER="${PG_SETTINGS[3]}"
export PGPASSFILE="$PGPASS_FILE"
unset PGPASSWORD || true
[[ -z "${PG_SETTINGS[4]}" ]] || export PGSSLMODE="${PG_SETTINGS[4]}"
[[ -z "${PG_SETTINGS[5]}" ]] || export PGSSLROOTCERT="${PG_SETTINGS[5]}"
[[ -z "${PG_SETTINGS[6]}" ]] || export PGSSLCERT="${PG_SETTINGS[6]}"
[[ -z "${PG_SETTINGS[7]}" ]] || export PGSSLKEY="${PG_SETTINGS[7]}"
[[ -z "${PG_SETTINGS[8]}" ]] || export PGSSLCRL="${PG_SETTINGS[8]}"
[[ -z "${PG_SETTINGS[9]}" ]] || export PGCONNECT_TIMEOUT="${PG_SETTINGS[9]}"
[[ -z "${PG_SETTINGS[10]}" ]] || export PGAPPNAME="${PG_SETTINGS[10]}"
[[ -z "${PG_SETTINGS[11]}" ]] || export PGTARGETSESSIONATTRS="${PG_SETTINGS[11]}"
fi

PLAIN_ARCHIVE="$WORK/$LABEL.dump"
if [[ "$BACKUP_MODE" == "direct" ]]; then
  pg_dump --no-password --format=custom --file="$PLAIN_ARCHIVE"
  pg_restore --list "$PLAIN_ARCHIVE" >/dev/null
  SERVER_VERSION="$(psql --no-password -X -A -t -v ON_ERROR_STOP=1 -c 'SHOW server_version_num' | tr -d '[:space:]')"
  DATABASE_NAME="$PGDATABASE"
  DUMP_CLIENT_VERSION="$(pg_dump --version)"
  RESTORE_CLIENT_VERSION="$(pg_restore --version)"
else
  compose_pg_command='
    set -eu
    : "${POSTGRES_DB:?POSTGRES_DB is required in the PostgreSQL container}"
    IFS= read -r PGPASSWORD || exit 1
    export PGPASSWORD
    exec pg_dump --no-password --host=127.0.0.1 --port=5432 \
      --username="$1" --dbname="$POSTGRES_DB" --format=custom
  '
  printf '%s\\n' "$BACKUP_DATABASE_PASSWORD" | docker compose "${compose_args[@]}" \
    exec -T "$BACKUP_COMPOSE_SERVICE" sh -ec "$compose_pg_command" sh "$BACKUP_DATABASE_USER" \
    > "$PLAIN_ARCHIVE"
  docker compose "${compose_args[@]}" exec -T "$BACKUP_COMPOSE_SERVICE" \
    pg_restore --list < "$PLAIN_ARCHIVE" >/dev/null
  compose_version_command='
    set -eu
    : "${POSTGRES_DB:?POSTGRES_DB is required in the PostgreSQL container}"
    IFS= read -r PGPASSWORD || exit 1
    export PGPASSWORD
    exec psql --no-password -X -A -t -v ON_ERROR_STOP=1 \
      -h 127.0.0.1 -p 5432 -U "$1" -d "$POSTGRES_DB" \
      -c "SHOW server_version_num"
  '
  SERVER_VERSION="$(printf '%s\\n' "$BACKUP_DATABASE_PASSWORD" | docker compose "${compose_args[@]}" \
    exec -T "$BACKUP_COMPOSE_SERVICE" sh -ec "$compose_version_command" sh "$BACKUP_DATABASE_USER" | tr -d '[:space:]')"
  DATABASE_NAME="$(docker compose "${compose_args[@]}" exec -T "$BACKUP_COMPOSE_SERVICE" sh -ec 'printf %s "$POSTGRES_DB"')"
  DUMP_CLIENT_VERSION="$(docker compose "${compose_args[@]}" exec -T "$BACKUP_COMPOSE_SERVICE" pg_dump --version)"
  RESTORE_CLIENT_VERSION="$(docker compose "${compose_args[@]}" exec -T "$BACKUP_COMPOSE_SERVICE" pg_restore --version)"
fi
[[ -s "$PLAIN_ARCHIVE" ]] || { echo "pg_dump produced an empty archive" >&2; exit 1; }
[[ "$SERVER_VERSION" =~ ^[0-9]+$ ]] || { echo "Could not read PostgreSQL server version" >&2; exit 1; }
[[ -n "$DATABASE_NAME" ]] || { echo "Could not determine PostgreSQL database name" >&2; exit 1; }

if [[ -n "$AGE_RECIPIENT" ]]; then
  ARTIFACT_NAME="$LABEL.dump.age"
  age --encrypt --recipient "$AGE_RECIPIENT" --output "$WORK/$ARTIFACT_NAME" "$PLAIN_ARCHIVE"
  [[ -s "$WORK/$ARTIFACT_NAME" ]] || { echo "age produced an empty encrypted archive" >&2; exit 1; }
  rm -f -- "$PLAIN_ARCHIVE"
  ENCRYPTION="age"
else
  ARTIFACT_NAME="$LABEL.dump"
  mv -- "$PLAIN_ARCHIVE" "$WORK/$ARTIFACT_NAME"
  ENCRYPTION="none"
fi

DIGEST="$(sha256sum -- "$WORK/$ARTIFACT_NAME" | awk '{print $1}')"
printf '%s  %s\n' "$DIGEST" "$ARTIFACT_NAME" > "$WORK/$ARTIFACT_NAME.sha256"
cat > "$WORK/metadata.txt" <<EOF
label=$LABEL
created_at_utc=$STAMP
database=$DATABASE_NAME
server_version_num=$SERVER_VERSION
archive_format=postgresql_custom
encryption=$ENCRYPTION
sha256=$DIGEST
pg_dump_version=$DUMP_CLIENT_VERSION
pg_restore_version=$RESTORE_CLIENT_VERSION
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

rm -f -- "$PGPASS_FILE" "$CONNECTION_FILE"
unset PGPASSFILE PGHOST PGPORT PGDATABASE PGUSER
mv -- "$WORK" "$FINAL_DIR"
WORK=""

if [[ "$ENCRYPTION" == "none" ]]; then
  echo "WARNING: local archive is not encrypted; do not copy it to shared/off-host storage." >&2
fi
if [[ "$REMOTE_COPY" == "not_configured" ]]; then
  echo "WARNING: no remote copy was configured; this is a local backup only." >&2
fi

echo "POSTGRES_BACKUP_OK label=$LABEL server_version_num=$SERVER_VERSION encryption=$ENCRYPTION remote_copy=$REMOTE_COPY" >&2
printf '%s/%s\n' "$FINAL_DIR" "$ARTIFACT_NAME"
\n'* && "$BACKUP_DATABASE_PASSWORD" != *
  echo "RCLONE_REMOTE requires AGE_RECIPIENT; refusing to upload a plaintext backup." >&2
  exit 1
fi
if [[ -n "$AGE_RECIPIENT" ]]; then
  command -v age >/dev/null 2>&1 || { echo "age is required when AGE_RECIPIENT is set" >&2; exit 1; }
fi
if [[ -n "$RCLONE_REMOTE" ]]; then
  command -v rclone >/dev/null 2>&1 || { echo "rclone is required when RCLONE_REMOTE is set" >&2; exit 1; }
fi

install -d -m 0700 "$BACKUP_DIR"
[[ -d "$BACKUP_DIR" && ! -L "$BACKUP_DIR" ]] || {
  echo "BACKUP_DIR must be a real directory, not a symlink" >&2
  exit 1
}
chmod 0700 "$BACKUP_DIR"
BACKUP_DIR="$(cd -- "$BACKUP_DIR" && pwd -P)"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BUNDLE_NAME="$LABEL-postgres-$STAMP"
FINAL_DIR="$BACKUP_DIR/$BUNDLE_NAME"
[[ ! -e "$FINAL_DIR" ]] || { echo "Backup destination already exists: $FINAL_DIR" >&2; exit 1; }
WORK="$(mktemp -d "$BACKUP_DIR/.incomplete-$BUNDLE_NAME.XXXXXX")"
cleanup() {
  if [[ -n "${WORK:-}" && -d "$WORK" ]]; then
    rm -rf -- "$WORK"
  fi
}
trap cleanup EXIT

PGPASS_FILE="$WORK/.pgpass"
CONNECTION_FILE="$WORK/.connection"
python3 - "$PGPASS_FILE" "$CONNECTION_FILE" <<'PY'
import os
import sys
from urllib.parse import parse_qs, unquote, urlsplit

url = os.environ.get("BACKUP_DATABASE_URL", "")
parts = urlsplit(url)
if parts.scheme not in {"postgres", "postgresql"}:
    raise SystemExit("BACKUP_DATABASE_URL must use postgres:// or postgresql://")
if not parts.hostname or not parts.username or parts.password is None:
    raise SystemExit("BACKUP_DATABASE_URL must include host, username and password")
database = unquote(parts.path.lstrip("/"))
if not database or parts.fragment:
    raise SystemExit("BACKUP_DATABASE_URL must include a database and no fragment")
query = parse_qs(parts.query, keep_blank_values=True, strict_parsing=False)
allowed = {
    "schema", "sslmode", "sslrootcert", "sslcert", "sslkey", "sslcrl",
    "connect_timeout", "application_name", "target_session_attrs",
}
unknown = set(query) - allowed
if unknown:
    raise SystemExit("Unsupported PostgreSQL URI option(s): " + ", ".join(sorted(unknown)))
if any(len(values) != 1 for values in query.values()):
    raise SystemExit("Duplicate PostgreSQL URI options are not supported")

host = parts.hostname
if ":" in host and not host.startswith("["):
    host = f"[{host}]"
port = str(parts.port or 5432)
user = unquote(parts.username)
password = unquote(parts.password)
if any("\n" in item or "\r" in item for item in (host, database, user, password)):
    raise SystemExit("Newlines are not supported in PostgreSQL connection fields")

def pgpass_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace(":", "\\:")

with open(sys.argv[1], "w", encoding="utf-8") as handle:
    handle.write(":".join(pgpass_escape(v) for v in (host, port, database, user, password)) + "\n")
os.chmod(sys.argv[1], 0o600)

settings = [
    host, port, database, user,
    query.get("sslmode", [""])[0],
    query.get("sslrootcert", [""])[0],
    query.get("sslcert", [""])[0],
    query.get("sslkey", [""])[0],
    query.get("sslcrl", [""])[0],
    query.get("connect_timeout", [""])[0],
    query.get("application_name", [""])[0],
    query.get("target_session_attrs", [""])[0],
]
with open(sys.argv[2], "wb") as handle:
    handle.write(b"\0".join(value.encode() for value in settings) + b"\0")
PY

mapfile -d '' -t PG_SETTINGS < "$CONNECTION_FILE"
[[ "${#PG_SETTINGS[@]}" -eq 12 ]] || { echo "Could not parse PostgreSQL connection settings" >&2; exit 1; }
export PGHOST="${PG_SETTINGS[0]}"
export PGPORT="${PG_SETTINGS[1]}"
export PGDATABASE="${PG_SETTINGS[2]}"
export PGUSER="${PG_SETTINGS[3]}"
export PGPASSFILE="$PGPASS_FILE"
unset PGPASSWORD || true
[[ -z "${PG_SETTINGS[4]}" ]] || export PGSSLMODE="${PG_SETTINGS[4]}"
[[ -z "${PG_SETTINGS[5]}" ]] || export PGSSLROOTCERT="${PG_SETTINGS[5]}"
[[ -z "${PG_SETTINGS[6]}" ]] || export PGSSLCERT="${PG_SETTINGS[6]}"
[[ -z "${PG_SETTINGS[7]}" ]] || export PGSSLKEY="${PG_SETTINGS[7]}"
[[ -z "${PG_SETTINGS[8]}" ]] || export PGSSLCRL="${PG_SETTINGS[8]}"
[[ -z "${PG_SETTINGS[9]}" ]] || export PGCONNECT_TIMEOUT="${PG_SETTINGS[9]}"
[[ -z "${PG_SETTINGS[10]}" ]] || export PGAPPNAME="${PG_SETTINGS[10]}"
[[ -z "${PG_SETTINGS[11]}" ]] || export PGTARGETSESSIONATTRS="${PG_SETTINGS[11]}"

PLAIN_ARCHIVE="$WORK/$LABEL.dump"
pg_dump --no-password --format=custom --file="$PLAIN_ARCHIVE"
[[ -s "$PLAIN_ARCHIVE" ]] || { echo "pg_dump produced an empty archive" >&2; exit 1; }
pg_restore --list "$PLAIN_ARCHIVE" >/dev/null
SERVER_VERSION="$(psql --no-password -X -A -t -v ON_ERROR_STOP=1 -c 'SHOW server_version_num' | tr -d '[:space:]')"
[[ "$SERVER_VERSION" =~ ^[0-9]+$ ]] || { echo "Could not read PostgreSQL server version" >&2; exit 1; }

if [[ -n "$AGE_RECIPIENT" ]]; then
  ARTIFACT_NAME="$LABEL.dump.age"
  age --encrypt --recipient "$AGE_RECIPIENT" --output "$WORK/$ARTIFACT_NAME" "$PLAIN_ARCHIVE"
  [[ -s "$WORK/$ARTIFACT_NAME" ]] || { echo "age produced an empty encrypted archive" >&2; exit 1; }
  rm -f -- "$PLAIN_ARCHIVE"
  ENCRYPTION="age"
else
  ARTIFACT_NAME="$LABEL.dump"
  mv -- "$PLAIN_ARCHIVE" "$WORK/$ARTIFACT_NAME"
  ENCRYPTION="none"
fi

DIGEST="$(sha256sum -- "$WORK/$ARTIFACT_NAME" | awk '{print $1}')"
printf '%s  %s\n' "$DIGEST" "$ARTIFACT_NAME" > "$WORK/$ARTIFACT_NAME.sha256"
cat > "$WORK/metadata.txt" <<EOF
label=$LABEL
created_at_utc=$STAMP
database=$PGDATABASE
server_version_num=$SERVER_VERSION
archive_format=postgresql_custom
encryption=$ENCRYPTION
sha256=$DIGEST
pg_dump_version=$(pg_dump --version)
pg_restore_version=$(pg_restore --version)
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

rm -f -- "$PGPASS_FILE" "$CONNECTION_FILE"
unset PGPASSFILE PGHOST PGPORT PGDATABASE PGUSER
mv -- "$WORK" "$FINAL_DIR"
WORK=""

if [[ "$ENCRYPTION" == "none" ]]; then
  echo "WARNING: local archive is not encrypted; do not copy it to shared/off-host storage." >&2
fi
if [[ "$REMOTE_COPY" == "not_configured" ]]; then
  echo "WARNING: no remote copy was configured; this is a local backup only." >&2
fi

echo "POSTGRES_BACKUP_OK label=$LABEL server_version_num=$SERVER_VERSION encryption=$ENCRYPTION remote_copy=$REMOTE_COPY" >&2
printf '%s/%s\n' "$FINAL_DIR" "$ARTIFACT_NAME"
\r'* ]] || {
    echo "Newlines are not supported in BACKUP_DATABASE_PASSWORD" >&2
    exit 1
  }
  command -v docker >/dev/null 2>&1 || { echo "docker is required for Compose mode" >&2; exit 1; }
  docker compose version >/dev/null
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
    echo "Compose PostgreSQL service is not running" >&2
    exit 1
  }
fi

if [[ -n "$RCLONE_REMOTE" && -z "$AGE_RECIPIENT" ]]; then
  echo "RCLONE_REMOTE requires AGE_RECIPIENT; refusing to upload a plaintext backup." >&2
  exit 1
fi
if [[ -n "$AGE_RECIPIENT" ]]; then
  command -v age >/dev/null 2>&1 || { echo "age is required when AGE_RECIPIENT is set" >&2; exit 1; }
fi
if [[ -n "$RCLONE_REMOTE" ]]; then
  command -v rclone >/dev/null 2>&1 || { echo "rclone is required when RCLONE_REMOTE is set" >&2; exit 1; }
fi

install -d -m 0700 "$BACKUP_DIR"
[[ -d "$BACKUP_DIR" && ! -L "$BACKUP_DIR" ]] || {
  echo "BACKUP_DIR must be a real directory, not a symlink" >&2
  exit 1
}
chmod 0700 "$BACKUP_DIR"
BACKUP_DIR="$(cd -- "$BACKUP_DIR" && pwd -P)"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BUNDLE_NAME="$LABEL-postgres-$STAMP"
FINAL_DIR="$BACKUP_DIR/$BUNDLE_NAME"
[[ ! -e "$FINAL_DIR" ]] || { echo "Backup destination already exists: $FINAL_DIR" >&2; exit 1; }
WORK="$(mktemp -d "$BACKUP_DIR/.incomplete-$BUNDLE_NAME.XXXXXX")"
cleanup() {
  if [[ -n "${WORK:-}" && -d "$WORK" ]]; then
    rm -rf -- "$WORK"
  fi
}
trap cleanup EXIT

PGPASS_FILE="$WORK/.pgpass"
CONNECTION_FILE="$WORK/.connection"
python3 - "$PGPASS_FILE" "$CONNECTION_FILE" <<'PY'
import os
import sys
from urllib.parse import parse_qs, unquote, urlsplit

url = os.environ.get("BACKUP_DATABASE_URL", "")
parts = urlsplit(url)
if parts.scheme not in {"postgres", "postgresql"}:
    raise SystemExit("BACKUP_DATABASE_URL must use postgres:// or postgresql://")
if not parts.hostname or not parts.username or parts.password is None:
    raise SystemExit("BACKUP_DATABASE_URL must include host, username and password")
database = unquote(parts.path.lstrip("/"))
if not database or parts.fragment:
    raise SystemExit("BACKUP_DATABASE_URL must include a database and no fragment")
query = parse_qs(parts.query, keep_blank_values=True, strict_parsing=False)
allowed = {
    "schema", "sslmode", "sslrootcert", "sslcert", "sslkey", "sslcrl",
    "connect_timeout", "application_name", "target_session_attrs",
}
unknown = set(query) - allowed
if unknown:
    raise SystemExit("Unsupported PostgreSQL URI option(s): " + ", ".join(sorted(unknown)))
if any(len(values) != 1 for values in query.values()):
    raise SystemExit("Duplicate PostgreSQL URI options are not supported")

host = parts.hostname
if ":" in host and not host.startswith("["):
    host = f"[{host}]"
port = str(parts.port or 5432)
user = unquote(parts.username)
password = unquote(parts.password)
if any("\n" in item or "\r" in item for item in (host, database, user, password)):
    raise SystemExit("Newlines are not supported in PostgreSQL connection fields")

def pgpass_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace(":", "\\:")

with open(sys.argv[1], "w", encoding="utf-8") as handle:
    handle.write(":".join(pgpass_escape(v) for v in (host, port, database, user, password)) + "\n")
os.chmod(sys.argv[1], 0o600)

settings = [
    host, port, database, user,
    query.get("sslmode", [""])[0],
    query.get("sslrootcert", [""])[0],
    query.get("sslcert", [""])[0],
    query.get("sslkey", [""])[0],
    query.get("sslcrl", [""])[0],
    query.get("connect_timeout", [""])[0],
    query.get("application_name", [""])[0],
    query.get("target_session_attrs", [""])[0],
]
with open(sys.argv[2], "wb") as handle:
    handle.write(b"\0".join(value.encode() for value in settings) + b"\0")
PY

mapfile -d '' -t PG_SETTINGS < "$CONNECTION_FILE"
[[ "${#PG_SETTINGS[@]}" -eq 12 ]] || { echo "Could not parse PostgreSQL connection settings" >&2; exit 1; }
export PGHOST="${PG_SETTINGS[0]}"
export PGPORT="${PG_SETTINGS[1]}"
export PGDATABASE="${PG_SETTINGS[2]}"
export PGUSER="${PG_SETTINGS[3]}"
export PGPASSFILE="$PGPASS_FILE"
unset PGPASSWORD || true
[[ -z "${PG_SETTINGS[4]}" ]] || export PGSSLMODE="${PG_SETTINGS[4]}"
[[ -z "${PG_SETTINGS[5]}" ]] || export PGSSLROOTCERT="${PG_SETTINGS[5]}"
[[ -z "${PG_SETTINGS[6]}" ]] || export PGSSLCERT="${PG_SETTINGS[6]}"
[[ -z "${PG_SETTINGS[7]}" ]] || export PGSSLKEY="${PG_SETTINGS[7]}"
[[ -z "${PG_SETTINGS[8]}" ]] || export PGSSLCRL="${PG_SETTINGS[8]}"
[[ -z "${PG_SETTINGS[9]}" ]] || export PGCONNECT_TIMEOUT="${PG_SETTINGS[9]}"
[[ -z "${PG_SETTINGS[10]}" ]] || export PGAPPNAME="${PG_SETTINGS[10]}"
[[ -z "${PG_SETTINGS[11]}" ]] || export PGTARGETSESSIONATTRS="${PG_SETTINGS[11]}"

PLAIN_ARCHIVE="$WORK/$LABEL.dump"
pg_dump --no-password --format=custom --file="$PLAIN_ARCHIVE"
[[ -s "$PLAIN_ARCHIVE" ]] || { echo "pg_dump produced an empty archive" >&2; exit 1; }
pg_restore --list "$PLAIN_ARCHIVE" >/dev/null
SERVER_VERSION="$(psql --no-password -X -A -t -v ON_ERROR_STOP=1 -c 'SHOW server_version_num' | tr -d '[:space:]')"
[[ "$SERVER_VERSION" =~ ^[0-9]+$ ]] || { echo "Could not read PostgreSQL server version" >&2; exit 1; }

if [[ -n "$AGE_RECIPIENT" ]]; then
  ARTIFACT_NAME="$LABEL.dump.age"
  age --encrypt --recipient "$AGE_RECIPIENT" --output "$WORK/$ARTIFACT_NAME" "$PLAIN_ARCHIVE"
  [[ -s "$WORK/$ARTIFACT_NAME" ]] || { echo "age produced an empty encrypted archive" >&2; exit 1; }
  rm -f -- "$PLAIN_ARCHIVE"
  ENCRYPTION="age"
else
  ARTIFACT_NAME="$LABEL.dump"
  mv -- "$PLAIN_ARCHIVE" "$WORK/$ARTIFACT_NAME"
  ENCRYPTION="none"
fi

DIGEST="$(sha256sum -- "$WORK/$ARTIFACT_NAME" | awk '{print $1}')"
printf '%s  %s\n' "$DIGEST" "$ARTIFACT_NAME" > "$WORK/$ARTIFACT_NAME.sha256"
cat > "$WORK/metadata.txt" <<EOF
label=$LABEL
created_at_utc=$STAMP
database=$PGDATABASE
server_version_num=$SERVER_VERSION
archive_format=postgresql_custom
encryption=$ENCRYPTION
sha256=$DIGEST
pg_dump_version=$(pg_dump --version)
pg_restore_version=$(pg_restore --version)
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

rm -f -- "$PGPASS_FILE" "$CONNECTION_FILE"
unset PGPASSFILE PGHOST PGPORT PGDATABASE PGUSER
mv -- "$WORK" "$FINAL_DIR"
WORK=""

if [[ "$ENCRYPTION" == "none" ]]; then
  echo "WARNING: local archive is not encrypted; do not copy it to shared/off-host storage." >&2
fi
if [[ "$REMOTE_COPY" == "not_configured" ]]; then
  echo "WARNING: no remote copy was configured; this is a local backup only." >&2
fi

echo "POSTGRES_BACKUP_OK label=$LABEL server_version_num=$SERVER_VERSION encryption=$ENCRYPTION remote_copy=$REMOTE_COPY" >&2
printf '%s/%s\n' "$FINAL_DIR" "$ARTIFACT_NAME"
