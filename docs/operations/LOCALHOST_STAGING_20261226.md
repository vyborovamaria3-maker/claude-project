# Localhost TLS staging

The first local profile passed its limited acceptance checks. T02 and T09 remain
in progress. The release decision remains **NO-GO**.

The owner selected local Docker and `localhost` with test TLS. This covers
one isolated profile. A production host and off-host recovery remain open.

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
access. The acceptance results below cover the corrected image.

## Accepted local profile

Source image commit: `1f44b728c936ae6c97f8508735290abf75092bdc`.
All **65/65** GitHub checks succeeded on this commit, including the actual
non-root Admin image entrypoint probe and PG17/recovery checks. This is the
image/tested source SHA; later inventory/documentation changes do not relabel
these images or imply that another source commit was deployed.

Project `codex-stage-93784ebc`, run `93784ebc-a9ae-4693-a2d2-b9dd24d898a1`:

| Application | Immutable local image ID |
|---|---|
| Launcher API | `sha256:c23010054b6eefad0f6b9150ce3c91140b21346df6ed86804d43c60e8d4771cb` |
| Primary Launcher UI | `sha256:56d40af707d7a8dd4470eca19b4470d1b4de8ba3df63db6deea050610e328035` |
| Admin / provisioner | `sha256:569f6e13d7cac2f3b29b0679b16450afcf04718b4cf662c8783b4a3a076b79cf` |

The engine reports Linux x86_64 / WSL2, Docker 29.4.2, Compose 5.1.3, 8 CPUs
and 4,107,964,416 bytes of VM memory. A subsequent read-only storage check
identified the active Docker Desktop data disk on C. The offline disk on D
was excluded from this profile. Application services are capped individually.
Eight owned volumes and two owned networks
are isolated from other projects. Runtime application users are non-root;
product and Admin runtime DB roles are not table owners, superusers, role/database
creators or public-schema creators. Bootstrap/migrator jobs have separate roles.

Acceptance reports recorded on 2026-12-26 between 18:05 and 18:25 UTC

- Strict CA-chain and localhost hostname verification; correct source SHA header;
  API and Admin readiness through TLS. No machine-wide trust-store change.
- Launcher real-backend login, sanitized success JSON, Secure/HttpOnly/Strict
  cookie, logout and foreign-origin rejection.
- Two Admin instances behind round-robin ingress: origin rejection, pending-MFA
  restriction, one TOTP accepted once, replay rejected, shared session and TOTP
  state retained after process restart, and logout revocation across instances.
- Stop only the owned Redis: real TLS login returns 503; restore the service.
- Chromium 156.0.8078.4: production form login and dashboard, mobile login at
  390px, Admin form/MFA/dashboard/logout, no unhandled page errors. Only this
  ephemeral browser allows the exact test leaf SPKI; external origins are
  blocked. HTTP acceptance separately validates the actual CA and hostname.
- Stop and start **all containers of this project**, retaining volumes: product
  user fingerprint and Alembic head unchanged, Admin MFA/session rows unchanged,
  authenticated Launcher cookie still accesses the protected trade-history API,
  unauthenticated access rejected, Redis AOF marker survives. Measured local
  stop/start-to-readiness was 31.62s; this is **not** production RTO or host reboot.

Local records contain sanitized check results and image IDs.
Credentials, private Compose files, CA keys and
session cookies remain outside Git. The generated CA/leaf expire after seven
days and are for this local environment only.

## Storage and acceptance limits

The live profile inventory finds product PG16.16 (57 tables, Alembic head
`0035_subscription_order_audit`), Admin PG17.12 (9 tables), Redis7.4.12 with AOF,
one chain `trade.db` (38 tables, integrity check OK) and two empty legacy Admin
`audit.db` files. WAL/SHM sidecars are not counted as databases. The chain store
has only bootstrap clock/metric/revision rows, with no supplied chain history;
the Admin SQLite files are not runtime authority in PostgreSQL mode.

Other stacks are **not deployed in this local profile**; their production state
remains UNKNOWN. T10's manifest corrects Mini App to SQLite and includes the
optional Launcher-bot SQLite task store. See the existing logical-store registry
in `DATABASE_INVENTORY_AND_BACKUP_RESTORE.md` for source boundaries.

The browser smoke validates rendering and authentication only. In the tested
image, the dashboard used a static username, empty series and a synthetic system
score. The follow-up fixes paid username validation on the API read model, uses
the server session on the primary dashboard and sidebar, and explicitly marks
missing personal analytics. The revised images still require TLS acceptance.
The dedicated launch and trade dashboards still depend on placeholder data.
Verified personal analytics remain a T33 blocker. Admin source/log registries
are intentionally empty in this profile.

Run `node scripts/check-compose-logging.mjs` to validate log rotation across
all active Compose definitions and the local build override. Each service
uses the json-file driver with a 10m rotation threshold and three files.
The new defaults apply at container creation. This check neither restarts
running containers nor truncates existing logs.

T02/T09/T10/T11/T13/T14 remain IN PROGRESS: full manifest staging, real host reboot,
representative-data migration, all RBAC/payment/provider scenarios, off-host
recovery and measured RPO/RTO, Firefox/WebKit/WebView, load/soak and independent
review remain unqualified. Production host/registry/secret manager are unknown.
