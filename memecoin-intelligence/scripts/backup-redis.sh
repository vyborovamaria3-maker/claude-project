#!/usr/bin/env bash
set -Eeuo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd -P)"
export BACKUP_COMPOSE_PROJECT_DIR="${BACKUP_COMPOSE_PROJECT_DIR:-$REPO_ROOT/memecoin-intelligence}"
export BACKUP_COMPOSE_FILE="${BACKUP_COMPOSE_FILE:-$REPO_ROOT/memecoin-intelligence/docker-compose.production.yml}"
export BACKUP_COMPOSE_SERVICE="${BACKUP_COMPOSE_SERVICE:-redis}"
exec bash "$REPO_ROOT/scripts/redis-compose-backup.sh" --label memecoin-redis "$@"
