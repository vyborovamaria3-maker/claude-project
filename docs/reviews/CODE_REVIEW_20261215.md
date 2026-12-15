# Whole-repository code review — 2026-12-15

## Scope and confidence

Review target: `main` at `9a69dcd2bcb9967519be108ea88c59a0f33f8911`.
Repository tree: 4,213 tracked files across multiple independent applications and tooling workspaces.

This is the **first high-risk review pass**, not a claim that all 4,213 files have been line-by-line audited. The pass inspected architecture/security guidance and representative authentication, payment/webhook, queue/outbox, runtime and deployment code in:
- `solana-launcher` (FastAPI auth, Telegram initData, mini-app Solana payment verification)
- `solana-subscription-service` (auth middleware, Telegram/Helius webhook, subscription confirmation)
- `telegram-miniapp/backend-new` (Helius webhook and atomic payment confirmation)
- `admin-site` (admin authentication/rate limiting, task queue, runtime worker configuration)
- `intelligence` and `packages/event-outbox` (PostgreSQL queue and transactional outbox)
- repository architecture/security documentation and CI workflows.

No production database, live service, external account, RPC payment, Telegram/X session, secret value, or production deployment was accessed. No tests were executed in a local checkout during this pass. Findings below are source-level findings; verify in isolated tests before remediation/merge.

## Confirmed findings

### CR-001 — Admin login throttling is process-local while multi-worker mode is supported
- **Severity:** P2 — Medium
- **Files:** `admin-site/app/auth.py:114-137`, `admin-site/app/main.py:110,152-170`, `admin-site/scripts/run_admin.py:7-32`
- **Evidence:** `LoginLimiter` stores attempts in an in-process dictionary protected by a thread lock. The app creates one limiter per worker process. The launcher explicitly supports `ADMIN_WEB_WORKERS` from 1 to 8 and only requires PostgreSQL when the count is greater than one; it does not share limiter state through that PostgreSQL database.
- **Impact:** With multiple Uvicorn workers, repeated password guesses are distributed across independent counters. The configured limit is therefore multiplied by the worker count, and workers may not agree whether an IP is blocked. This weakens the intended brute-force control.
- **Recommendation:** Move the counter to an atomic shared backend (Redis or a PostgreSQL row/advisory-lock implementation) with a fixed-window or sliding-window algorithm. Fail closed for production if the shared backend is unavailable. Add a multi-worker integration test proving that the total attempts across workers cannot exceed the configured limit.
- **Confidence:** High; directly follows from the per-process state and supported worker configuration.

### CR-002 — Telegram callback authentication route has no endpoint rate limit
- **Severity:** P2 — Medium
- **Files:** `solana-launcher/backend/app/api/v1/auth.py:430-465`
- **Evidence:** The sibling `/telegram/verify` route applies `_rate_limit` using `auth_verify_rate_limit`; `/telegram/callback` performs the same signed initData verification and may create/update a user, write auth metadata and issue a token, but does not call `_rate_limit`.
- **Impact:** The callback route can be repeatedly invoked without the application-level per-IP limit applied to the sibling verification route. Invalid attempts also create auth-log records, increasing avoidable database work.
- **Recommendation:** Apply the same shared limiter before signature verification, with a route-specific key (and optionally a second account/IP dimension). Ensure rate-limiter backend failures fail closed for this sensitive endpoint in production. Add tests for the threshold, Retry-After response, and no token issuance after throttling.
- **Confidence:** High; direct source comparison with the sibling route.

### CR-003 — Telegram initData verifier accepts future auth_date values
- **Severity:** P2 — Medium
- **Files:** `solana-launcher/backend/app/services/auth.py:91-123`
- **Evidence:** The verifier rejects data only when `now - auth_date > max_age`. It has no upper bound for `auth_date` relative to the current time. A signed payload with a future timestamp therefore passes the age check and remains acceptable until the clock catches up and the configured age window elapses.
- **Impact:** The intended freshness window is not strictly enforced for future-dated signed payloads. This can extend the replay window if a future-dated payload is ever accepted or produced due to clock skew.
- **Recommendation:** Reject timestamps beyond a small documented clock-skew allowance (for example, 60–120 seconds), reject non-positive/invalid configured maximum ages at settings validation, and add tests for just-inside/just-outside future skew and the exact max-age boundary.
- **Confidence:** High; direct source-level condition.

## Reviewed areas with no finding recorded in this pass

- `solana-subscription-service`: inspected webhook secret comparison and payment confirmation transaction. The confirmation path re-reads payment state under a per-user row lock and uses a conditional pending-to-confirmed update before extending entitlement. This is a positive control, not proof of all payment flows.
- `telegram-miniapp/backend-new`: inspected Helius webhook verification and payment confirmation. The database helper conditionally claims a pending payment inside a transaction before extending subscription, preventing repeated delivery from extending twice.
- `packages/event-outbox`: inspected Postgres claim/ACK/NACK fencing and transaction ownership comments. No defect is asserted from the inspected excerpt; lease/replay behavior still requires the existing integration suite on a disposable PostgreSQL instance.
- `intelligence/worker`: inspected queue state transitions and retry primitives. Full worker lifecycle, concurrency and dead-letter behavior remain to be checked.
- `solana-launcher/app/api/miniapp/verify-payment`: inspected Telegram identity check, order ownership, finalized-chain payment lookup and completion call. Full backend completion transaction and RPC edge cases remain open review items.

## Explicitly not verified

- Actual production values for `ADMIN_WEB_WORKERS`, Redis availability, rate-limit configuration and proxy topology.
- Runtime authorization and CSRF behavior across every API route.
- Full route-by-route ownership/tenant isolation in the monorepo.
- Every SQL migration, transaction boundary, isolation level and index.
- Every collector's retry, lease fencing, duplicate handling, backpressure and shutdown behavior.
- Complete Solana token/SOL transfer edge cases, reorg/finality handling and payment idempotency across every product.
- Dependency advisories against the current full production dependency graph.
- All Dockerfiles, compose files, GitHub Actions workflows and deployment scripts.
- Live backup/restore, production branch protection, deployed schema parity, external provider credentials and operational monitoring.

## Next review order

1. Finish auth/session/tenant isolation and all payment/webhook routes.
2. Review database access boundaries, SQL injection surfaces, migrations and transaction invariants.
3. Review X/TG collectors, durable queues, outboxes, retries, lease fencing and backpressure.
4. Review Solana RPC decoding, token-account ownership, finalized/reorg semantics and amount arithmetic.
5. Review model/backtest temporal leakage, sample selection, calibration and signal claims.
6. Review CI/CD permissions, untrusted PR execution, Docker runtime hardening, dependency policy and deployment rollback.
7. Run relevant isolated test suites and latest-head CI; record all unrun checks as NOT RUN.

## Review policy

This report intentionally records findings separately from remediation. No production code or `main` branch files were modified by this review pass. Fixes should be made in dedicated branches/PRs with focused regression tests; do not merge solely because the report is present.
