#!/usr/bin/env bash
set -Eeuo pipefail
# Only CI supplies the actual disposable source and backup client environment.
kind="${1:?postgres or redis}"
case "$kind" in
  postgres) script=scripts/postgres-backup.sh; restore=scripts/postgres-restore-check.sh ;;
  redis) script=scripts/redis-compose-backup.sh; restore=scripts/redis-restore-check.sh ;;
  *) exit 2 ;;
esac
test -n "${RUNNER_TEMP:-}"
fixture="$(mktemp -d "$RUNNER_TEMP/parallel-backup.XXXXXXXX")"
export BACKUP_DIR="$fixture/backups"
mkdir -m 0700 "$fixture/bin"
real_date="$(command -v date)"
cat > "$fixture/bin/date" <<'SH'
#!/usr/bin/env bash
if [[ "$*" == '-u +%Y%m%dT%H%M%SZ' ]]; then
  printf '%s\n' 20261230T000000Z
else
  exec "$REAL_BACKUP_TEST_DATE" "$@"
fi
SH
chmod 0700 "$fixture/bin/date"
export REAL_BACKUP_TEST_DATE="$real_date"
export PATH="$fixture/bin:$PATH"
unset AGE_RECIPIENT RCLONE_REMOTE
bash "$script" --label concurrent > "$fixture/one" &
one_pid=$!
bash "$script" --label concurrent > "$fixture/two" &
two_pid=$!
wait "$one_pid"
wait "$two_pid"
one="$(cat "$fixture/one")"
two="$(cat "$fixture/two")"
test "$one" != "$two"
test "$(dirname "$one")" != "$(dirname "$two")"
for archive in "$one" "$two"; do
  test -s "$archive"
  test -s "$archive.sha256"
  [[ "$(basename "$(dirname "$archive")")" == concurrent-"$kind"-20261230T000000Z-* ]]
  (cd "$(dirname "$archive")" && sha256sum --check "$(basename "$archive").sha256")
  bash "$restore" "$archive"
done
test "$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d | wc -l)" -eq 2
echo "CONCURRENT_BACKUP_RESTORE_OK kind=$kind"
