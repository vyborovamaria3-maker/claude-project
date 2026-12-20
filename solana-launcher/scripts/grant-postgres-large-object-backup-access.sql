\set ON_ERROR_STOP on

-- Refresh SELECT ACLs for every migrator-owned large object immediately
-- before the scheduled backup. PostgreSQL has no default-privilege mechanism
-- for large objects, so grants made only during provisioning become stale.
--
-- Required psql variables: bootstrap_user, migrator_user, backup_user, readonly_user.
-- This must run as the configured bootstrap superuser; it never changes large-object
-- ownership and refuses unknown owners rather than silently omitting data.

SELECT (rolsuper AND rolname = :'bootstrap_user') AS caller_is_bootstrap_superuser
FROM pg_roles
WHERE rolname = current_user
\gset
\if :caller_is_bootstrap_superuser
\else
  \echo 'Large-object ACL refresh requires the configured bootstrap superuser'
  DO $lo$ BEGIN
    RAISE EXCEPTION 'Large-object ACL refresh bootstrap identity check failed';
  END; $lo$;
\endif

SELECT (
  :'bootstrap_user' <> :'migrator_user'
  AND :'bootstrap_user' <> :'backup_user'
  AND :'bootstrap_user' <> :'readonly_user'
  AND :'migrator_user' <> :'backup_user'
  AND :'migrator_user' <> :'readonly_user'
  AND :'backup_user' <> :'readonly_user'
  AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migrator_user')
  AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'backup_user')
  AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'readonly_user')
) AS role_configuration_valid
\gset
\if :role_configuration_valid
\else
  \echo 'Large-object ACL refresh received missing or overlapping role identities'
  DO $lo$ BEGIN
    RAISE EXCEPTION 'Large-object ACL refresh role configuration check failed';
  END; $lo$;
\endif

SELECT EXISTS (
  SELECT 1
  FROM pg_largeobject_metadata
  WHERE lomowner <> (SELECT oid FROM pg_roles WHERE rolname = :'migrator_user')
) AS has_unexpected_large_object_owner
\gset
\if :has_unexpected_large_object_owner
  \echo 'Large-object ACL refresh refused: an object is not owned by the migration role'
  DO $lo$ BEGIN
    RAISE EXCEPTION 'Large-object ACL refresh ownership check failed';
  END; $lo$;
\endif

BEGIN;
SELECT format(
  'GRANT SELECT ON LARGE OBJECT %s TO %I, %I',
  oid,
  :'backup_user',
  :'readonly_user'
)
FROM pg_largeobject_metadata
WHERE lomowner = (SELECT oid FROM pg_roles WHERE rolname = :'migrator_user')
\gexec
COMMIT;

\echo 'LARGE_OBJECT_BACKUP_ACLS_REFRESHED'
