# Local TEST credential sync and irreversible TEST-only deletion

This is a default-disabled local TEST feature, not a production deployment. Do not enable it for a public frontend, weaken production-mode MFA/reauth, or use legacy register-password (which can extend entitlement or create a different identity).

## Credential sync
The TEST service verifies fresh Telegram TEST initData, exact TEST UUID/TG identity and one paid zero-cost DEMO grant. It persists a request UUID before requesting Core credential sync. Private issuer sends existing bcrypt-sha256 v2/bcrypt hash, not plaintext. Core validates exact loopback scope, distinct key, proof freshness, login, UUID, Telegram ID, grant SHA, unchanged expiry (at most 30 days). It atomically creates one ordinary Core account with same UUID/login/hash/expiry, no canonical Telegram ID attachment, generation 0 and no billing order. Private TEST ledger binds scoped association. Existing login, UUID, Telegram ID, grant, disabled account or changed hash/expiry are never overwritten.

Only exact retries for same request and still-active generation-0 account return receipt. Status path read-only. Ambiguous call never justifies another grant or credential delivery. TEST must finalize durable journal before returning password. Without configured bridge, existing TEST-only issuance must report websiteReady=false, not claim website access.

## Hard delete
Only a disabled, ordinary, synced TEST account is eligible for separate irreversible action. Legacy imported rows without authoritative TEST credential ledger cannot use it; they require separately reviewed exact scope. Admin requires MFA, fresh reauth, same-origin JSON, typed full canonical UUID, exact generation and trusted sanitized TEST projection with signed identity and one exact zero-cost paid DEMO. Core refuses linked wallet/Telegram identity, real canonical orders, web order history, invite ownership, unknown FK dependencies, conflicting identities or unrelated auth history. It never uses generic SQL delete by login or handle.

Four phases:
1. Explicit Admin grant creates durable Core pending identity gate, using Admin key only. Core verifies exact ledger and disabled generation, never silently disables/restores another account.
2. Dedicated TEST-admin bridge receives exact operation. It verifies authorized Core status using its separate issuer key, prepares durable TEST gate and scoped evidence, and blocks TEST registration/authentication.
3. TEST issuer sends exact prepare receipt to Core commit. Core atomically deletes exact TEST user/ledger/own allowed auth records and inserts minimal pseudonymous audit and revocation tombstones. Core gate remains. TEST deletes only verified zero-cost synthetic rows while retaining pending gate and sends exact deleted receipt to Core finalize.
4. Core confirms absence, clears raw pending UUID/login/TG ID, stores minimal operation/evidence, returns final receipt. TEST verifies receipt before releasing gate. Only then can same Telegram ID register new account with new UUID, password and DEMO grant.

An uncertain reply leaves gates pending. Check opaque operation ID/status and reconcile using durable exact receipts. No automatic retry of destructive commit, silent restore, or removal of gates. Admin only holds Core Admin grant key and dedicated TEST-admin bridge key, never TEST issuer key. Core status completed means Core finalized; TEST must still acknowledge final receipt.

PostgreSQL database-level identity trigger serializes pending gate and sync reservations with same advisory locks; user insert/identity update/reactivation cannot bypass via legacy registration/link/payment routes. Completed deletion keeps only SHA256 digests of old random UUID, request/grant ID and credential hash digest to prevent replay and old JWT subject resurrection. No raw target login, Telegram ID or password retained by Core's completed operation.

## Configuration and deployment prerequisites
Core local only, explicit TEST_LOCAL_CONTROL_SCOPE=local-telegram-test and actual frontend URL with localhost/127.0.0.1/::1 and explicit port. Public URL, SQL debug logging or non-PostgreSQL live database rejected. SQLite is test-only. Do not change existing ENVIRONMENT=production local security configuration.
Distinct secret keys (each 32–512 characters, never browser-exposed):
- TEST_CREDENTIAL_SYNC_KEY: only TEST issuer and scoped Core sync endpoint.
- TEST_ACCOUNT_DELETE_ADMIN_KEY: Admin ↔ Core grant/status.
- TEST_ACCOUNT_DELETE_ISSUER_KEY: TEST orchestrator ↔ Core commit/finalize/status.
- TEST_ACCOUNT_DELETE_AUDIT_KEY: Core only; HMAC binding after raw data cleared.

Admin exact local TEST mode + POTAPOFF_TEST_HARD_DELETE_SCOPE=local-telegram-test, POTAPOFF_TEST_DELETE_CORE_ADMIN_KEY, POTAPOFF_TEST_DELETE_BRIDGE_URL (verified local internal endpoint only), POTAPOFF_TEST_DELETE_BRIDGE_KEY. Admin must not hold issuer key. TEST service must implement actual authenticated /api/v1/test-admin/hard-delete/prepare and reconcile orchestration and verify Core authority before any TEST mutation. Separate TEST adapter, signed registration integration, durable journal, receipt IDs, reconciliation and service-to-service connectivity must be reviewed together. Do not set these keys until full isolated integration verified. Existing MFA/reauth remains required for destructive actions.

Migration branch 0039_test_local_accounts depends on 0037, not unrelated payment revision 0036. Full repo head is merge 0040. On existing local Core 0037, only explicit 0039 after backup, restore rehearsal, trigger tests and separate approval; do not upgrade heads or stamp. PostgreSQL 16 actual trigger/concurrency/auth tests and both-store protocol tests are required in CI before activation. Downgrade refuses ledger/deletion/tombstone history. Do not restart old generation-unaware verifier after revocation.

For previously completed one-off TEST deletion before ledger existed, seed only its old UUID SHA256 tombstone from verified private local deletion receipt before enabling sync, after explicit review/approval. Never hardcode private UUID or credentials in repository or reconstruct deleted records.

Local Admin HTML may load /static/x-workspace-v1/app.js rather than base /static/app.js. When approved for local testing, merge only verified renderer into actual referenced bundle, preserve X workspaces, verify strict TLS and exact served SHA; no blind replacement of existing Admin projections.

This source candidate is not deployed; isolated pure/SQLite proof and UI fixture tests are not substitute for actual FastAPI/PostgreSQL and TEST/Core end-to-end CI. No live credential issuance or deletion was performed by this candidate.
