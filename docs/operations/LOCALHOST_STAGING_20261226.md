# Localhost TLS staging

Status: **IN PROGRESS; release NO-GO**.

The repository owner selected the local Docker environment on drive D and
`localhost` with test TLS. This allows isolated T02/T09 qualification without a
public domain. It does not establish a production host or off-host recovery.

The first profile contains the primary Launcher UI/API, separate product PG16
and Admin PG17 databases, Redis7, two Admin instances and a local TLS proxy.
Only `127.0.0.1:28443` (Launcher) and `127.0.0.1:28444` (Admin) are published.
Application containers use an internal Docker network; only the proxy also
joins the ingress network. External collectors, provider jobs, workers and real
payments are outside this first profile and remain disabled/unqualified.

Images are built sequentially from a clean Git archive, not from local installed
dependencies, and pinned to immutable local image IDs. Fresh project names,
resource ownership labels, private generated credentials, separate volumes and
read-only binds prevent reuse of working databases or credential files. The test
CA and keys remain in the task directory; no system certificate store is changed.
HTTPS acceptance must explicitly verify the test CA and hostname.

The `1e824746f8dd00ad2c566fa9c69b3ed439d439cd` baseline passed all 65 GitHub
checks. A first local image launch then exposed a missing import path in the
Admin database provisioner: `python scripts/provision_admin_postgres.py` could
not import `app`. The CI role rehearsal had called its functions from an already
configured import path, so it missed the script-entrypoint failure. Product
roles, actual Alembic migrations and API readiness succeeded in this launch;
Admin provisioner failure correctly prevented the dependent proxy from starting.

The entrypoint now inserts its own package root before importing application
stores. A regression reproduces the failure with isolated Python from an empty
working directory and passes after remediation. The real non-root production
image also has an explicit CI startup-import check with no network or database
access. Fresh images and HTTPS acceptance are required on the corrected commit.

Remaining acceptance for this profile: strict TLS/hostname verification, real
UI/API cookie login/logout and origin rejection, shared Admin MFA through the
proxy, runtime-role checks, bounded dependency outage/restart and fresh CI on the
corrected commit. The user-facing evidence packet records actual image IDs,
resource ownership, results and any access instructions. Do not copy private
Compose/environment files, passwords, CA keys or session cookies into GitHub.
