#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT HUP INT TERM

make_stubs() {
  case_dir=$1
  mkdir -p "$case_dir/bin"
  cat > "$case_dir/bin/psql" <<'PSQL'
#!/bin/sh
{
  printf 'psql %s\n' "$*"
  input=$(cat)
  [ -z "$input" ] || printf '%s\n' "$input"
} >> "$COMMAND_LOG"
case "$*" in
  *to_regclass*) printf '%s\n' "$MIGRATION_TABLE_EXISTS" ;;
  *finished_at*) printf '%s\n' "$BASELINE_APPLIED" ;;
esac
case "$input" in
  *"GRANT CREATE ON DATABASE"*)
    [ "$FAIL_GRANT_ACK" != "1" ] || exit 19
    ;;
esac
PSQL
  cat > "$case_dir/bin/npm" <<'NPM'
#!/bin/sh
printf 'npm %s\n' "$*" >> "$COMMAND_LOG"
case "$*" in
  *prisma:deploy*) exit "$DEPLOY_EXIT" ;;
  *prisma:seed*) exit 0 ;;
esac
NPM
  chmod +x "$case_dir/bin/psql" "$case_dir/bin/npm"
}

run_case() {
  name=$1
  expected=$2
  migration_table=$3
  baseline=$4
  fail_grant=$5
  deploy_exit=$6
  case_dir="$scratch/$name"
  make_stubs "$case_dir"
  export COMMAND_LOG="$case_dir/commands.log"
  export MIGRATION_TABLE_EXISTS="$migration_table"
  export BASELINE_APPLIED="$baseline"
  export FAIL_GRANT_ACK="$fail_grant"
  export DEPLOY_EXIT="$deploy_exit"
  : > "$COMMAND_LOG"

  set +e
  PATH="$case_dir/bin:$PATH" \
    DATABASE_URL='postgresql://migrator:fixture@127.0.0.1:5432/fixture' \
    POSTGRES_BOOTSTRAP_USER='bootstrap' \
    POSTGRES_BOOTSTRAP_PASSWORD='fixture-password' \
    POSTGRES_MIGRATOR_USER='migrator' \
    POSTGRES_DB='fixture' \
    COMMAND_LOG="$COMMAND_LOG" \
    MIGRATION_TABLE_EXISTS="$MIGRATION_TABLE_EXISTS" \
    BASELINE_APPLIED="$BASELINE_APPLIED" \
    FAIL_GRANT_ACK="$FAIL_GRANT_ACK" \
    DEPLOY_EXIT="$DEPLOY_EXIT" \
    sh "$root/scripts/run-prisma-migrations.sh"
  actual=$?
  set -e

  [ "$actual" -eq "$expected" ] || {
    echo "$name: expected exit $expected, got $actual" >&2
    cat "$COMMAND_LOG" >&2
    exit 1
  }
  cp "$COMMAND_LOG" "$scratch/$name.log"
}

# If GRANT committed but the client lost its acknowledgement, the EXIT trap
# must still attempt REVOKE because the cleanup guard is set before GRANT.
run_case grant-ack-lost 19 f f 1 0
grep -Fq 'GRANT CREATE ON DATABASE' "$scratch/grant-ack-lost.log"
grep -Fq 'REVOKE CREATE ON DATABASE' "$scratch/grant-ack-lost.log"
if grep -Fq 'prisma:deploy' "$scratch/grant-ack-lost.log"; then
  echo "Migration ran after the temporary privilege grant failed" >&2
  exit 1
fi

# A failed Prisma deploy must preserve its exit code while still revoking
# the temporary database CREATE privilege; seeding must not run.
run_case deploy-failed 42 f f 0 42
grep -Fq 'GRANT CREATE ON DATABASE' "$scratch/deploy-failed.log"
grep -Fq 'REVOKE CREATE ON DATABASE' "$scratch/deploy-failed.log"
grep -Fq 'npm run prisma:deploy' "$scratch/deploy-failed.log"
if grep -Fq 'prisma:seed' "$scratch/deploy-failed.log"; then
  echo "Prisma seed ran after migration deployment failed" >&2
  exit 1
fi

# An already-applied immutable baseline needs no temporary CREATE grant.
run_case baseline-applied 0 t t 0 0
if grep -Eq 'GRANT CREATE ON DATABASE|REVOKE CREATE ON DATABASE' "$scratch/baseline-applied.log"; then
  echo "Already-baselined database received an unnecessary CREATE grant" >&2
  exit 1
fi
grep -Fq 'npm run prisma:deploy' "$scratch/baseline-applied.log"
grep -Fq 'npm run prisma:seed' "$scratch/baseline-applied.log"

echo "PRISMA_MIGRATION_PRIVILEGE_CLEANUP_OK"
