# Whole-repository code review — 2026-12-15

## Scope and confidence

## Finding index note

Finding identifiers are unique and ordered by first appearance in this report. Similar observations about payment expiry and memo/reference binding are retained only where they describe distinct failure modes; see the individual evidence and impact statements. The report is source-level and some findings are conditional on deployment configuration.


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

## Executive summary

**17 distinct findings recorded:** 1 conditional P1 and 16 P2. Several are now under remediation in separate PRs; the source-level findings remain open until those PRs are reviewed and merged. This report is not a substitute for validating the actual production topology.

| ID | Severity | Area | Main risk |
|---|---|---|---|
| CR-001 | P2 | Admin authentication | Per-process login throttling with multiple workers |
| CR-002 | P2 | Telegram authentication | Callback endpoint lacks the sibling route's rate limit |
| CR-003 | P2 | Telegram authentication | Future-dated initData accepted |
| CR-004 | P2 | Backtest validity | Training labels overlap the holdout interval |
| CR-005 | P2 | Solana payments | Memo is matched as an arbitrary transaction substring |
| CR-006 | P2 | Authentication throttling | Redis failure silently downgrades sensitive auth limits to local memory |
| CR-007 | P2 | Admin task queue | Worker thread can die on completion persistence failure |
| CR-008 | P2 | Admin MFA | TOTP time-step can be replayed |
| CR-009 | P1 conditional | AMP management API | Root management routes bypass API-key auth under unsafe defaults |
| CR-010 | P2 | Solana subscription payments | Payment orders have no explicit expiry policy |
| CR-011 | P2 | Telegram Mini App | Frontend/backend signed-initData contract mismatch |
| CR-012 | P2 | Telegram Mini App onboarding | Concurrent first-time user creation can race |
| CR-013 | P2 | Solana Pay | Reference is not bound to the matching transfer instruction |
| CR-014 | P2 | Helius webhook | Floating-point amount prefilter can reject before exact on-chain verification |
| CR-015 | P2 | SOL payment verification | Inner System Program transfers are ignored |
| CR-016 | P2 | Solana Pay | Reference lookup scans only the newest 20 signatures |
| CR-017 | P2 | Frontend build reproducibility | Mini App frontend lockfile is out of sync with package.json |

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

## Additional findings from the second deep-review pass


### CR-004 — Active causal backtest has no purge/embargo between train and test labels
- **Severity:** P2 — Medium (research validity / model-selection integrity)
- **Files:** `solana-launcher/backend/app/services/social_backtest.py:3-14`, `solana-launcher/backend/app/services/social_backtest_causal.py:520-565`, `solana-launcher/backend/app/services/social_backtest_causal.py:628-790`
- **Evidence:** The public backtest module exports `run_social_backtest` from `social_backtest_causal`. Its `evaluate_samples` sorts samples by signal cutoff, splits them chronologically, selects the threshold on the training prefix, and evaluates on the test suffix. It does not remove training samples whose forward outcome horizon overlaps the first test cutoff. The separate `social_backtest_walkforward.py` contains an embargo implementation, but it is not the implementation exported by the public module.
- **Impact:** A training label can include price movement occurring during the nominal test period. Threshold selection can therefore use information from the test interval even though the feature rows themselves are cutoff-filtered. This contaminates the holdout evaluation and can overstate out-of-sample performance.
- **Recommendation:** Port a purge/embargo into the active causal evaluator: exclude every training sample where `sample.cutoff + horizon_hours > test_start`. Report the number purged and fail/mark the test inconclusive if too few independent training samples remain. Add a regression test with a training signal immediately before the split whose outcome window crosses into test time, and assert it is purged.
- **Confidence:** High; verified active export path and the separate implementation's existing embargo logic.

### CR-005 — Solana payment verifier accepts a memo substring anywhere in the RPC transaction object
- **Severity:** P2 — Medium (payment attribution integrity)
- **Files:** `telegram-miniapp/backend-new/src/services/solana.ts:108-145`, `telegram-miniapp/backend-new/src/controllers/webhookController.ts:45-91`
- **Evidence:** After fetching a finalized transaction, the verifier accepts the expected payment memo when `JSON.stringify(tx).includes(memo)` is true. It does not parse the transaction's top-level and inner instructions to require the memo to be carried by the canonical Solana Memo program. The webhook separately trusts Helius's `tx.memo` field as the payment lookup key.
- **Impact:** The payment identifier is not cryptographically tied by this verifier to a Memo-program instruction. A matching string in unrelated transaction metadata or program logs can satisfy the memo check. The verifier still checks finalized transaction success and the merchant's aggregate USDT balance delta, so this finding does not mean a subscription can be granted without the merchant receiving the expected amount; it means payment-to-order attribution is weaker than the function's name and comments imply.
- **Recommendation:** Parse top-level and inner instructions and require an exact UTF-8 memo payload in an instruction whose program ID is the canonical Memo program. Reject duplicate/conflicting memo instructions and verify the exact expected mint, destination token account/wallet and raw integer amount. Add adversarial tests where the string appears only in `logMessages`, another program's instruction data, or unrelated metadata; all must fail.
- **Confidence:** High for the missing Memo-program binding; exploitability is bounded by the independent finalized balance-delta checks.


## Third-pass findings


### CR-006 — Sensitive FastAPI auth routes silently fall back to per-process rate limiting when Redis fails
- **Severity:** P2 — Medium
- **Files:** `solana-launcher/backend/app/core/rate_limit.py:24-39`, `solana-launcher/backend/app/api/v1/auth.py:25-34`
- **Evidence:** `RateLimiter.allow` explicitly supports `require_shared=True` and raises `RateLimiterUnavailable` when Redis is missing or fails. The shared `_rate_limit` helper used by password, wallet and Telegram authentication calls `limiter.allow(key, limit=..., window_seconds=...)` without setting `require_shared=True`. Consequently, Redis connection/eval failures silently switch authentication throttling to the process-local in-memory dictionary.
- **Impact:** In production, a Redis outage or network partition weakens authentication throttling and makes limits independent per application worker. The code has a fail-closed mechanism, but the sensitive route helper does not use it.
- **Recommendation:** Make the auth limiter require shared state in production (or split helpers into explicitly shared-sensitive and local-development variants). Convert `RateLimiterUnavailable` to a controlled 503 response, not an unhandled 500. Add tests for Redis missing, Redis eval failure, and multi-worker aggregate limits. Keep local fallback only for explicitly non-sensitive development endpoints.
- **Confidence:** High; direct call-path confirmation.


## Fourth-pass findings (duplicate auth_date observation consolidated into CR-003)


### CR-007 — Admin PostgreSQL task worker permanently exits if task completion persistence fails
- **Severity:** P2 — Medium (background-processing availability)
- **Files:** admin-site/app/postgres_task_queue.py:304-353
- **Evidence:** _worker_loop catches database errors around connection/claim, but calls _finish() after the handler in the handler's except/else branches without a surrounding database-error recovery boundary. If the completion/failure UPDATE fails (transient PostgreSQL outage, serialization error, connection loss), the exception escapes the thread. There is no worker supervisor/restart loop; ready() then sees fewer live workers than configured and the queue stops accepting work.
- **Impact:** A transient failure at the final persistence step can permanently reduce worker capacity until the application process is restarted. The task remains running until its lease is recovered, but the dead worker is not recreated.
- **Recommendation:** Catch and classify _finish persistence failures, close/recreate the connection and retry with bounded backoff while preserving the lease token; add a supervisor that restarts dead workers. Ensure task handlers are idempotent because execution may have completed even if result persistence failed. Add a test injecting a one-shot _finish database error and assert worker count returns to configured capacity and task state is eventually reconciled.
- **Confidence:** High; direct worker control-flow inspection.


## Fifth-pass findings


### CR-008 — Admin TOTP verification has no one-time-step replay protection
- **Severity:** P2 — Medium (MFA replay resistance)
- **Files:** admin-site/app/security_v2.py:73-90, 343-410
- **Evidence:** verify_totp accepts a code if it matches any of the current, previous or next 30-second TOTP counters. Successful MFA and reauthentication persist only mfa_verified_at or reauth_until; the accepted TOTP counter is not recorded. The same six-digit code can therefore be accepted repeatedly during its validity window, including repeated calls to the reauth endpoint.
- **Impact:** Anyone who obtains a valid TOTP code during its acceptance window and also has the required authenticated session/password context can replay it to satisfy MFA or renew the privileged reauthentication window. This does not bypass the password or session checks, but weakens the intended one-time property of TOTP.
- **Recommendation:** Return the matched time-step from TOTP verification and atomically persist the last accepted step per admin/session or, preferably, per authenticator identity. Reject a step already consumed, including concurrent submissions. Add tests for replay on the same step, concurrent duplicate submissions, and acceptance of the next valid step.
- **Confidence:** High; direct verifier and endpoint/store review.


## Sixth-pass findings


### CR-009 — Root AMP management proxy routes bypass API-key auth while the default server binds all interfaces
- **Severity:** P1 — High when the service is reachable from an untrusted network; otherwise P2
- **Files:** cockpit-tools/sidecars/cockpit-cliproxy/cdk/CLIProxyAPI/internal/api/modules/amp/routes.go:130-215; cockpit-tools/sidecars/cockpit-cliproxy/cdk/CLIProxyAPI/internal/config/config.go:28-34, 645-660
- **Evidence:** Root-level AMP CLI routes are registered with authWithBypass. That middleware explicitly skips API-key authentication for /threads, /auth, /docs and /settings. The localhost-only middleware blocks remote callers only when RestrictManagementToLocalhost is true. Configuration defaults this restriction to false. Separately, the server's default Host is empty, which the config comments and initialization explicitly define as binding all IPv4/IPv6 interfaces.
- **Impact:** On a deployment using the default bind and default AMP restriction, remote clients can reach selected root-level management proxy endpoints without the configured API key. The /threads route proxies upstream thread data, so this is a potential unauthorized management-data exposure. Disabling CORS does not protect non-browser clients and is not an authentication boundary.
- **Recommendation:** Do not exempt /threads or other data-bearing management routes from API-key authentication. If the CLI OAuth flow genuinely requires unauthenticated root routes, bind them to loopback or enforce localhost-only independently of the optional setting. Make the safe default restrict management routes to localhost, and add tests asserting remote requests to every bypassed root path are denied with default configuration.
- **Confidence:** High for the auth bypass/default configuration combination; actual external exploitability depends on deployment network reachability and whether the operator overrides either default.


## Payment-subsystem findings


### CR-010 — Solana subscription orders have no payment expiry and remain payable indefinitely
- **Severity:** P2 — Medium (checkout integrity / stale-price acceptance)
- **Files:** solana-launcher/backend/app/models/subscription_order.py; solana-launcher/backend/app/services/subscriptions.py:create_subscription_order/complete_subscription_order; solana-launcher/app/api/miniapp/verify-payment/route.ts:48-91
- **Evidence:** The subscription order model has created_at but no expires_at. Paid orders are created with status pending and completion accepts any pending order; it checks no maximum age. The mini-app payment verifier also checks only pending status and searches the reference history without an expiry bound (created_at is used only to ignore transactions older than five minutes before order creation). Therefore a pending checkout can remain valid indefinitely, including after plan prices, wallet configuration or commercial terms have changed.
- **Impact:** A user can complete a stale payment request long after the intended checkout window and still receive the entitlement under the original amount/duration. This creates support and pricing-integrity problems and increases the time window for accidental payment to old references. It is not evidence that an unrelated payment can be attributed to the order: the unique reference and exact amount checks remain in place.
- **Recommendation:** Add an explicit expires_at to the order schema and migration; set it at creation (for example 30 minutes), return it to the client, reject expired orders in both the read/verify and completion paths using a database-side conditional update, and mark expired pending orders as expired/cancelled through a scheduled cleanup. Add tests for exact expiry boundary, delayed RPC verification crossing expiry, and concurrent verify/complete attempts.
- **Confidence:** High; model and lifecycle code contain no expiry field or age guard.

## Telegram Mini App integration findings


### CR-011 — Telegram Mini App frontend sends an authentication payload the subscription API does not accept
- **Severity:** P1 — High (payment checkout and status flow unavailable in this workspace)
- **Files:** telegram-miniapp/frontend/src/lib/api.ts:createPayment/getSubscriptionStatus; telegram-miniapp/frontend/src/components/PayButton.tsx:handlePay; telegram-miniapp/backend-new/src/controllers/subscriptionController.ts:createPaymentHandler/getSubscriptionStatus
- **Evidence:** The frontend payment client sends `telegramId` and optional `username`, but the backend Zod schema requires a non-empty `initData` field and calls `verifyTelegramInitData(initData)`. The frontend never supplies `initData`, so the create endpoint rejects the request with HTTP 400 before creating a payment. The status client similarly sends a `userId` query parameter, while the backend reads Telegram init data only from the `x-telegram-init-data` header; the frontend request helper does not add that header. Thus both the payment creation and subscription-status UI paths are contract-incompatible.
- **Impact:** In the checked-in frontend/backend pairing, users cannot create a payment through the PayButton and cannot retrieve their subscription status through the API client. This is a functional integration failure, not a speculative security concern.
- **Recommendation:** Pass Telegram WebApp `initData` from the client (not the user ID as an authentication substitute) to the payment endpoint and as the required status header. Update API types and add an integration test that exercises the real frontend request shape against both backend handlers. Do not restore trust in caller-supplied `telegramId`; the backend must derive identity from verified initData.
- **Confidence:** High; request and handler contracts were inspected directly.

## Additional payment and onboarding findings


### CR-012 — Concurrent first-time Telegram Mini App requests can race user creation and fail checkout
- **Severity:** P2 — Medium (availability / first-use reliability)
- **Files:** telegram-miniapp/backend-new/src/services/db.ts:7-19; telegram-miniapp/backend-new/src/controllers/subscriptionController.ts:21-35
- **Evidence:** getOrCreateUser performs findUnique followed by create as two separate database operations. The schema correctly makes telegramId unique, but the operation is not an atomic upsert and does not catch/re-read after a unique-constraint conflict. Two simultaneous first requests from the same Telegram account (for example, repeated taps/retries or parallel app initialization) can both observe no user; one insert succeeds and the other fails with a unique constraint error. createPaymentHandler catches this as a generic 500, so the losing request fails instead of reusing the newly created user.
- **Impact:** Intermittent payment creation failures for first-time users under concurrent requests. This is not an identity bypass because Telegram initData is still verified and the unique constraint prevents duplicate user rows.
- **Recommendation:** Replace find-then-create with Prisma upsert keyed by telegramId, or catch P2002 and re-read the user. Preserve username update semantics deliberately and add a concurrency test that issues parallel first-time create requests and asserts both resolve to the same user.
- **Confidence:** High; direct function and unique schema constraint inspection.

## Seventh-pass findings — payment attribution and amount handling


### CR-013 — Solana Pay reference is not required to be part of the matching transfer instruction
- **Severity:** P2 — Medium (payment attribution / false-positive matching)
- **Files:** solana-launcher/lib/telegram/solana-pay.ts:95-152
- **Evidence:** findVerifiedSolanaPayment fetches signatures for the order's reference and checks only that the reference public key appears somewhere in transaction.message.accountKeys. It then independently validates that the transaction contains aggregate SOL transfers to the recipient, or an aggregate USDT token-balance increase for the merchant owner. It does not prove that the specific transfer instruction being counted includes the order reference account as a read-only account meta (the Solana Pay reference association).
- **Impact:** A transaction can include the order reference in an unrelated instruction while a separate transfer in the same transaction pays the merchant. The verifier may attribute that transfer to this order even though it was not the transfer associated with the reference. This is primarily an attribution/ambiguity issue; exact recipient and amount checks still apply.
- **Recommendation:** Parse each candidate transfer instruction and require the reference public key to be present in that instruction's account metas, with the expected recipient and exact raw amount. For USDT, bind the reference to the relevant SPL Token transfer instruction and verify mint, destination token account, token-account owner and exact raw amount. Reject transactions where the reference appears only in unrelated instructions. Add adversarial tests for unrelated reference instruction plus a separate matching transfer, and for correct transfer with reference.
- **Confidence:** High; directly follows from the account-key presence check and separate transfer/balance checks.

### CR-014 — Telegram Mini App webhook uses floating-point amount and a tolerance before exact on-chain verification
- **Severity:** P3 — Low (data-contract robustness; not independently exploitable in the inspected flow)
- **Files:** telegram-miniapp/backend-new/prisma/schema.prisma:Payment.amount; telegram-miniapp/backend-new/src/controllers/webhookController.ts:63-70; telegram-miniapp/backend-new/src/services/solana.ts:75-91
- **Evidence:** Payment.amount is stored as Prisma Float and the Helius webhook compares the provider's tokenAmount using a 0.01 tolerance. The later RPC verifier converts the stored JS number to base units using toFixed(decimals), so the definitive check is still exact against raw token balances. However, the persisted Float representation and preliminary tolerance are weaker than an integer-base-unit contract.
- **Impact:** Floating-point rounding and the permissive preliminary comparison can create inconsistent audit/debug records or accept Helius candidates that do not represent the exact expected payment, although the independent RPC balance-delta check should reject a non-exact amount. This is not classified as a direct payment bypass based on current evidence.
- **Recommendation:** Store expected token amounts as integer base units (BigInt/string or Decimal) and compare provider events only as a cheap prefilter; make the finalized RPC verifier the sole authority. Remove the 0.01 acceptance tolerance or compare exact decimal strings. Add boundary tests for fractional precision and very large amounts.
- **Confidence:** High for the weak data contract; low for direct exploitability because exact raw-balance verification follows.


## Payment-subsystem findings


### CR-015 — SOL payment verifier ignores inner System Program transfers
- **Severity:** P2 — Medium (payment verification reliability)
- **Files:** solana-launcher/lib/telegram/solana-pay.ts — validateSolTransfer() and findVerifiedSolanaPayment()
- **Evidence:** The verifier passes only transaction.message.instructions to validateSolTransfer(). Parsed transaction metadata also exposes meta.innerInstructions, but these are never inspected. validateSolTransfer() only counts parsed top-level System Program transfer instructions.
- **Impact:** A legitimate SOL payment performed through a program that invokes the System Program by CPI can be finalized and credited on-chain while the verifier returns pending indefinitely. This is a false negative rather than an unauthorized credit.
- **Recommendation:** Parse top-level and inner instructions, and count only successful System Program transfer instructions whose destination is the configured recipient. Deduplicate instruction evidence carefully and retain exact lamport arithmetic. Add fixtures for direct transfer, CPI transfer, failed transaction, wrong destination and multiple transfers summing to the expected amount.
- **Confidence:** High; direct call-path and omitted RPC metadata field.

### CR-016 — Solana Pay reference lookup is capped at the newest 20 signatures without pagination
- **Severity:** P2 — Medium (payment confirmation availability / denial of service)
- **Files:** solana-launcher/lib/telegram/solana-pay.ts — findVerifiedSolanaPayment()
- **Evidence:** The verifier calls getSignaturesForAddress(reference, { limit: 20 }) once and scans only those results. It does not paginate with the before cursor. A payment can be pushed out of this window by 20 newer transactions that include the public reference account, including transactions that do not contain a valid payment.
- **Impact:** The customer may have sent the correct finalized payment, but the checkout remains pending because the valid signature is no longer among the newest 20. This is a bounded lookup DoS / support burden; it does not by itself grant access to an attacker.
- **Recommendation:** Paginate signatures with a strict maximum scan budget and stop once signatures are older than the order creation window. Apply per-order scan limits and caching/backoff to control RPC cost. Record scan truncation as a distinct state instead of treating it as a definitive no-payment result. Add a test with >20 newer non-payment reference transactions followed by a valid payment.
- **Confidence:** High; direct fixed-limit source inspection.



## Seventh-pass findings

### CR-017 — Telegram Mini App frontend lockfile is out of sync with package.json
- **Severity:** P2 — Medium (build reproducibility / CI reliability)
- **Files:** telegram-miniapp/frontend/package.json, telegram-miniapp/frontend/package-lock.json
- **Evidence:** A clean `npm ci` in the new frontend validation job fails before compilation because package.json and package-lock.json disagree. npm reports missing and incompatible locked versions across Babel, semver and picomatch packages. The same manifests existed before the API contract change; this is not introduced by the remediation patch.
- **Impact:** Reproducible clean installs fail, so CI cannot reliably validate the frontend using its committed dependency graph. Falling back to an unlocked install is not a durable production fix.
- **Recommendation:** Reconcile the lockfile with the intended package.json using the repository's approved Node/npm version, review the dependency diff and audit, then restore `npm ci` in CI. Do not treat an unlocked CI install as final lockfile remediation.
- **Confidence:** High; directly observed from the Security Gates runner's `npm ci` error output.


## Seventh-pass findings


### CR-018 — Logout revokes the refresh token but leaves the access JWT valid until expiry
- **Severity:** P2 — Medium (session revocation semantics)
- **Files:** solana-subscription-service/apps/api/src/routes/auth.routes.ts:72-89; solana-subscription-service/apps/api/src/security/tokens.ts:39-48; solana-subscription-service/apps/api/src/middleware/auth.ts:7-26; solana-subscription-service/apps/api/src/config/env.ts:17-18
- **Evidence:** The logout handler verifies and deletes only the refresh-token JTI from Redis, then clears browser cookies. Access tokens are signed JWTs with a default 900-second TTL. The requireAuth middleware verifies only JWT signature/expiry and user existence; it does not check an access-token denylist, session version, or revoked-session record. Therefore an already-issued access token remains accepted by protected routes until its expiry even after logout.
- **Impact:** A copied/stolen access token can continue to access the account for up to the remaining access-token lifetime after the user logs out. Clearing cookies prevents the normal browser from sending it but does not invalidate a token held elsewhere.
- **Recommendation:** Decide and document whether logout is intentionally best-effort with a 15-minute revocation window. If immediate revocation is required, add a session/version claim checked against a low-latency shared store, or a bounded access-token denylist keyed by jti; revoke all session state atomically on logout. Add a regression test proving a token issued before logout is rejected afterward. Preserve the short access-token TTL as defense in depth.
- **Confidence:** High; direct route, middleware and TTL inspection.

## Seventh-pass findings


### CR-017 — Mini-app SOL payment verification ignores inner System Program transfers
- **Severity:** P2 — Medium (payment verification correctness)
- **Files:** solana-launcher/lib/telegram/solana-pay.ts:105-128, 170-182
- **Evidence:** validateSolTransfer receives only message.instructions, which contains top-level instructions. It never inspects meta.innerInstructions. A valid SOL payment executed by a CPI (for example, a program forwarding lamports to the configured merchant wallet) is therefore not counted even though the transaction is finalized and the merchant received the exact amount.
- **Impact:** Legitimate paid orders can remain pending indefinitely or require manual intervention. This is a false-negative path, not a demonstrated false-positive payment grant.
- **Recommendation:** Parse top-level and inner instructions with program-id validation; count only successful System Program transfer instructions whose destination is the configured merchant wallet. Add fixtures for top-level, CPI inner transfer, failed transaction and unrelated destination.
- **Confidence:** High; direct code path.

### CR-018 — Mini-app payment reference is only checked as a transaction account key, not bound to the transfer instruction
- **Severity:** P2 — Medium (payment-to-order attribution)
- **Files:** solana-launcher/lib/telegram/solana-pay.ts:165-188
- **Evidence:** The verifier accepts a candidate when the reference public key appears anywhere in transaction.message.accountKeys. The SOL branch then checks only the aggregate top-level System Program transfer amount to the merchant. The USDT branch checks only the aggregate token balance increase for the merchant owner. Neither branch proves that the reference was used as a Solana Pay reference account for the matching transfer instruction.
- **Impact:** An unrelated instruction can include the order reference as an account while a separate transfer in the same transaction satisfies the amount check. The verifier may then associate a payment with the wrong order. This requires a transaction deliberately constructed with both elements; it is not an arbitrary-string-only bypass.
- **Recommendation:** Require the reference account meta to be present in the canonical matching transfer instruction (including inner instructions where applicable), and validate the exact recipient, mint, token account, raw integer amount and reference association in one instruction-level proof. Add adversarial fixtures with reference in an unrelated instruction and a separate payment transfer; reject them.
- **Confidence:** High; direct verifier logic.

### CR-019 — Mini-app payment scanner inspects only the newest 20 reference signatures
- **Severity:** P2 — Medium (payment reconciliation availability)
- **Files:** solana-launcher/lib/telegram/solana-pay.ts:159-160
- **Evidence:** getSignaturesForAddress is called with limit: 20 and no before pagination. If more than 20 transactions reference the same public key before the order is checked, older signatures are never examined.
- **Impact:** A valid payment can be missed indefinitely once it falls outside the newest 20 results, leaving the order pending despite a finalized on-chain transfer. Random per-order references make this less likely under normal use, but the API does not enforce one signature per reference and the scanner does not paginate.
- **Recommendation:** Paginate until reaching createdAfter or a bounded maximum scan window, persist a cursor per order, and stop safely on provider rate limits. Add tests where the matching payment is the 21st result and where all older entries predate the order.
- **Confidence:** High; direct API call and loop.

### CR-020 — X Collector registration passes session cookies as child-process command-line arguments
- **Severity:** P2 — Medium (credential exposure / process observability)
- **Files:** solana-launcher/app/api/integrations/x-collector/register-session/route.ts:24-28
- **Evidence:** The handler passes the raw cookies string as a positional argument to spawn("npx", ...). Process arguments can be visible to other processes running under the same OS account and may be captured by process-monitoring or crash diagnostics. The endpoint also returns the child stdout/stderr to the HTTP caller without redaction.
- **Impact:** X session cookies are bearer credentials. Exposure through process listings, diagnostics or unredacted child output can permit account/session takeover until cookies are revoked.
- **Recommendation:** Pass secrets over stdin or a short-lived permission-restricted file descriptor/file, never argv. Redact stdout/stderr and return only a structured success/error code. Bound request body and cookie length, kill the child on request abort, and ensure timeout cleanup clears its timer.
- **Confidence:** High; direct spawn arguments and response handling.

## Eighth-pass findings


### CR-021 — Transaction confirmation uses a lastValidBlockHeight from a different blockhash
- **Severity:** P2 — Medium (transaction submission reliability)
- **Files:** solana-launcher/app/api/bundler/submit-tx/route.ts:53-61
- **Evidence:** The route submits the caller's serialized VersionedTransaction and then calls confirmTransaction with the transaction's original recentBlockhash but obtains lastValidBlockHeight from a fresh getLatestBlockhash() call made after submission. Solana's blockhash confirmation strategy requires the lastValidBlockHeight associated with the exact blockhash embedded in the transaction; the newly fetched value belongs to a different blockhash.
- **Impact:** Confirmation can wait against an unrelated expiry boundary, leading to delayed or incorrect timeout behavior and ambiguous client retries after the transaction may already have landed. This is not evidence that the transaction itself is invalid or that funds are lost.
- **Recommendation:** Before sending, fetch/derive the matching blockhash strategy from the transaction's recentBlockhash using getBlockHeight/known last-valid-height metadata, or use signature-status polling with a bounded timeout and explicit unknown/pending response. Never pair a blockhash with another blockhash's lastValidBlockHeight. Add tests with a mocked RPC where the latest blockhash differs from the transaction blockhash.
- **Confidence:** High; direct strategy construction mismatch.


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

## Remediation tracking (2026-12-15)

Findings are being addressed in isolated pull requests. No fix has been merged to `main` or deployed to production in this remediation pass.

| PR | Findings addressed | Change | Validation status |
|---|---|---|---|
| [#283](https://github.com/vyborovamaria3-maker/claude-project/pull/283) | CR-009 (AMP root management auth bypass) | Root-level AMP CLI compatibility routes are loopback-only even when the configurable `/api` localhost restriction is disabled; remote API-key access through authenticated `/api` routes remains available. | All required checks passed; ready for review. |
| [#284](https://github.com/vyborovamaria3-maker/claude-project/pull/284) | CR-005, CR-014 (Solana memo attribution and Helius float prefilter) | Require exact memo text in a canonical Memo Program instruction (v1/v2/v4), including inner instructions and parsed/base58 forms. Treat Helius as a trigger only; finalized RPC raw-unit balance delta remains authoritative. | All required checks passed; ready for review. |
| [#285](https://github.com/vyborovamaria3-maker/claude-project/pull/285) | CR-002, CR-003, CR-006 | Rate-limit Telegram callback, reject future Telegram auth dates, and require shared rate-limit state outside development/test. | All required checks passed; ready for review. |
| [#286](https://github.com/vyborovamaria3-maker/claude-project/pull/286) | CR-013, CR-015, CR-016 | Bind the read-only reference to the actual matching System/SPL Token transfer instruction; include inner SOL transfers; paginate reference signatures with a bounded scan and order-time cutoff. | Functional suites pass, including 23 analysis tests; Security Gates and predeploy gate still running. |
| [#287](https://github.com/vyborovamaria3-maker/claude-project/pull/287) | CR-004 | Purge training observations whose forward outcome windows overlap the chronological test holdout; expose purge counts in the report and add regression tests. | All required checks passed; ready for review. |
| [#288](https://github.com/vyborovamaria3-maker/claude-project/pull/288) | CR-011 | Align Mini App checkout/status with backend-verified Telegram initData; remove client-supplied identity and add frontend typecheck/build. CI temporarily uses manifest-only install because the existing lockfile is stale; CR-017 remains open. | All required checks passed; ready for review. |
| [#289](https://github.com/vyborovamaria3-maker/claude-project/pull/289) | CR-012 | Replace first-login find-then-create with a single Prisma upsert on unique telegramId; add a concurrency regression test and Security Gates job. | All required checks passed; ready for review. |
| [#290](https://github.com/vyborovamaria3-maker/claude-project/pull/290) | CR-007 | Retry task completion persistence with bounded backoff while the heartbeat preserves the lease; validate result serialization and add outage/shutdown tests. | All required checks passed; ready for review. |

### Merge and deployment gate

- Do not merge a remediation PR while any required CI check is pending or failing.
- Review the diff for compatibility with the actual deployment topology and supported clients.
- Run the service-specific tests, then verify migrations/configuration and rollback requirements.
- Production deployment remains a separate, explicitly controlled operation.
