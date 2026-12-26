#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "$0")/../.." && pwd)"
container="potapoff-lo-grant-ci-$$"
scratch="$(mktemp -d)"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT

docker run -d --rm --network none --name "$container" \
  -e POSTGRES_PASSWORD=ci-large-object-bootstrap-password \
  postgres:16-alpine >/dev/null
ready=0
for _ in $(seq 1 60); do
  # pg_isready on the Unix socket can observe the image's temporary init
  # server, which is stopped before the final postmaster starts. Require the
  # init-complete marker and a successful authenticated TCP query instead.
  if docker logs "$container" 2>&1 | grep -Fq 'PostgreSQL init process complete; ready for start up.' &&
     docker exec -e PGPASSWORD=ci-large-object-bootstrap-password "$container" \
       pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1 &&
     docker exec -e PGPASSWORD=ci-large-object-bootstrap-password "$container" \
       psql -h 127.0.0.1 -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1 \
       -c "SELECT 1" 2>/dev/null | grep -qx "1"; then
    ready=1
    break
  fi
  sleep 1
done
[[ "$ready" == 1 ]] || { echo "Disposable PostgreSQL final postmaster did not become ready" >&2; exit 1; }

# The object is deliberately created AFTER the initial role setup, reproducing
# the gap: PostgreSQL has no ALTER DEFAULT PRIVILEGES equivalent for LOs.
docker exec "$container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -c "
  CREATE ROLE potapoff_migrator LOGIN;
  CREATE ROLE potapoff_backup LOGIN;
  CREATE ROLE potapoff_readonly LOGIN;
  SET ROLE potapoff_migrator;
  SELECT lo_create(424242);
  SELECT lo_put(424242, 0, convert_to('created-after-provisioning', 'UTF8'));
  RESET ROLE;
" >/dev/null

# The same refresh used by the production backup job must be idempotent and
# grant only SELECT to the two export identities.
refresh() {
  docker exec -i "$container" psql -X -U postgres -d postgres \
    -v ON_ERROR_STOP=1 \
    -v bootstrap_user=postgres \
    -v migrator_user=potapoff_migrator \
    -v backup_user=potapoff_backup \
    -v readonly_user=potapoff_readonly \
    < "$root/solana-launcher/scripts/grant-postgres-large-object-backup-access.sql"
}
refresh > "$scratch/refresh.log"
grep -Fxq "LARGE_OBJECT_BACKUP_ACLS_REFRESHED" "$scratch/refresh.log"
refresh >/dev/null

for role in potapoff_backup potapoff_readonly; do
  value="$(docker exec "$container" psql -X -U "$role" -d postgres -Atq -v ON_ERROR_STOP=1 \
    -c "SELECT convert_from(lo_get(424242), 'UTF8')")"
  [[ "$value" == "created-after-provisioning" ]] || {
    echo "$role cannot read the newly-created large object" >&2
    exit 1
  }
  privileges="$(docker exec "$container" psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1 \
    -c "SELECT COALESCE(bool_or(grantee = (SELECT oid FROM pg_roles WHERE rolname = '$role') AND privilege_type = 'SELECT'), false)::text || ':' || COALESCE(bool_or(grantee = (SELECT oid FROM pg_roles WHERE rolname = '$role') AND privilege_type = 'UPDATE'), false)::text FROM pg_largeobject_metadata CROSS JOIN LATERAL aclexplode(COALESCE(lomacl, acldefault('L', lomowner))) WHERE oid = 424242")"
  [[ "$privileges" == "true:false" ]] || {
    echo "$role received unexpected large-object privileges: $privileges" >&2
    exit 1
  }
done

# A dump taken with the dedicated backup identity must include a BLOBS TOC entry.
docker exec "$container" pg_dump -U potapoff_backup -d postgres -Fc > "$scratch/backup.dump"
docker exec -i "$container" pg_restore --list < "$scratch/backup.dump" > "$scratch/toc.txt"
grep -Fq " BLOBS " "$scratch/toc.txt" || {
  echo "Backup archive omitted large-object data" >&2
  exit 1
}

# Restore the exact archive into a fresh database and compare the object bytes.
docker exec "$container" createdb -U postgres restored
docker exec -i "$container" pg_restore --exit-on-error --no-owner --no-acl \
  -U postgres -d restored < "$scratch/backup.dump"
restored_value="$(docker exec "$container" psql -X -U postgres -d restored -Atq -v ON_ERROR_STOP=1 \
  -c "SELECT convert_from(lo_get(424242), 'UTF8')")"
[[ "$restored_value" == "created-after-provisioning" ]] || {
  echo "Restored large-object bytes differ from the source" >&2
  exit 1
}

# Unknown ownership is a stop condition, not a silent partial backup.
docker exec "$container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "SELECT lo_create(424243)" >/dev/null
if refresh > "$scratch/unowned.log" 2>&1; then
  echo "ACL refresh accepted a large object not owned by the migration role" >&2
  exit 1
fi
grep -Fq "Large-object ACL refresh refused" "$scratch/unowned.log" || {
  echo "Unexpected failure while rejecting an unowned large object" >&2
  exit 1
}

# The helper must refuse a non-superuser caller.
if docker exec -i "$container" psql -X -U potapoff_backup -d postgres \
    -v ON_ERROR_STOP=1 \
    -v bootstrap_user=postgres \
    -v migrator_user=potapoff_migrator \
    -v backup_user=potapoff_backup \
    -v readonly_user=potapoff_readonly \
    < "$root/solana-launcher/scripts/grant-postgres-large-object-backup-access.sql" \
    > "$scratch/non-superuser.log" 2>&1; then
  echo "ACL refresh unexpectedly ran as the backup identity" >&2
  exit 1
fi
grep -Fq "requires the configured bootstrap superuser" "$scratch/non-superuser.log"

# Even another superuser must not impersonate the configured bootstrap role.
if docker exec -i "$container" psql -X -U postgres -d postgres \
    -v ON_ERROR_STOP=1 \
    -v bootstrap_user=not_the_bootstrap \
    -v migrator_user=potapoff_migrator \
    -v backup_user=potapoff_backup \
    -v readonly_user=potapoff_readonly \
    < "$root/solana-launcher/scripts/grant-postgres-large-object-backup-access.sql" \
    > "$scratch/wrong-bootstrap.log" 2>&1; then
  echo "ACL refresh accepted a different superuser than the configured bootstrap identity" >&2
  exit 1
fi
grep -Fq "requires the configured bootstrap superuser" "$scratch/wrong-bootstrap.log"

echo "LARGE_OBJECT_BACKUP_GRANT_AND_RESTORE_OK"
