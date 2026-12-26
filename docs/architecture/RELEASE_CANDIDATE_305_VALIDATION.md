# Release candidate #305: validation and checkout reconciliation

This is a review checklist, not authorization to deploy, credit or refund.

## Database rehearsal

- Run the predeploy gate on a disposable PostgreSQL 16 fixture. It now upgrades the populated pre-expiry revision to the current head as a non-superuser, checks paid/pending row preservation and expiry backfill, verifies the index, and exercises old-writer inserts and pending-login uniqueness under the restricted runtime role.
- Restore a representative sanitized backup into an isolated database and measure migration duration and locking. Verify the X Collector ledger before migration 051 and run its interruption/retry regression. Record the observed results; do not alter a live ledger manually.
- Old application writers can insert after 0030 but still do not enforce expiry. Stop old checkout/completion workers before enabling the new policy. Do not treat compatibility of inserts as compatibility of payment processing.

## Local API baseline

Start the main and candidate builds on distinct loopback ports with identical disposable SQLite snapshots and matching environment settings. Do not point the script at a reverse proxy to production, shared databases, or a live collector. Run from solana-launcher:

    node --test scripts/market-overview-benchmark.test.mjs
    node scripts/market-overview-benchmark.mjs http://127.0.0.1:3001 http://127.0.0.1:3002

The tool performs three warmups and twenty measured requests per build, in batches of two. It reports p50 and p95 latency, rejects redirects and synthetic data, and refuses non-loopback targets. Repeat in alternating order and separately measure cold start and real browser navigation. The tool does not establish a production SLA.

## SOL and USDT validation

Use mocked RPC evidence regressions first, then an independently approved isolated staging payment environment. The USDT mint in the application is mainnet-specific; a devnet test token is not equivalent to that mint. Do not send real funds or assume a devnet token exercises the production USDT branch. Verify finalized execution, exact amount, recipient, reference, mint, and unique signature. Verify disabled-account and duplicate-payment rejection.

## Late or conflicting payments

A closed checkout or reconciliation_required response does not prove whether a payment was sent or refunded. Support should record the order identifier and transaction signature through an authenticated channel, without requesting wallet seeds, private keys or passwords. Check the original order terms, finalized on-chain evidence, other orders using the signature and account eligibility. Pending confirmations must not be treated as absence of funds.

Before release, the product owner must approve a policy for payments verified after expiry, reassigned logins, cancelled orders, and disabled accounts. Until that policy and auditable execution controls are implemented, keep such cases in manual review; do not automatically credit, refund, extend a subscription or reopen an order. No policy change or real transaction is authorized by this document.

## Release gates

- All required CI on the exact candidate commit, not an earlier head.
- Verified staging migration/restore, Redis availability and MFA locking.
- Approved reconciliation policy, staging payment results and recorded API/browser measurements.
- Explicit release approval; no automatic merge or deployment.


## Code-review remediation additions

- Alembic 0031 preserves expired/cancelled demo history while enforcing one live or used demo per user. Downgrade refuses historical duplicates rather than deleting rows. Alembic 0032 persists verified payment evidence; downgrade refuses nonempty evidence history.
- The checkout verifier reports evidence before attempting completion, including evidence found for closed orders. The scoped administrative GET /api/v1/subscriptions/payment-evidence lists unresolved observations without exposing passwords. One row per order/signature pair preserves conflicts across orders; the existing completion signature uniqueness remains unchanged. This is trusted verifier evidence, not an independent on-chain accounting or refund service. It cannot discover a transfer nobody requests to verify.
- For maintenance reminders and expiry notifications, migrate the Prisma schema before starting new workers and stop old maintenance workers before cutover. Expiry transition and enqueue share a transaction; period-specific keys deduplicate events, claims use leases, retries are bounded, DEAD rows require review. Delivery is at-least-once on ambiguous provider or commit failure; Telegram does not supply an idempotency key. No old expiry messages are replayed. Other notification paths are not migrated to this outbox.
- Checkout creation now locks an existing order before its owning user row, matching payment completion's order-to-user lock order. A regression checks the PostgreSQL SQL lock sequence; it is not a substitute for the required concurrent PostgreSQL completion/replacement rehearsal.
- The PostgreSQL outbox rehearsal uses a dedicated ephemeral CI database and mocked Telegram delivery. It exercises rollback, concurrent enqueue/claim, retry, obsolete event and exhausted lease handling. Passing it is not proof of real Telegram delivery.


## Privileged subscription recovery audit

Alembic 0035 adds `subscription_order_audit_events`. A successful admin-only recovery writes its audit fact in the same database transaction as payment settlement and entitlement activation; a failed or repeated recovery does not create another fact. The admin-only `GET /api/v1/subscriptions/orders/{payload}/audit-events` endpoint returns bounded, paginated event metadata and never returns credentials or password hashes.

The event records the privileged API-key class, not a human operator identity: the current shared-key authentication does not identify individual administrators. This history is append-only by application/API contract, not a tamper-proof external ledger. Preserve database backups and restrict direct table mutation privileges operationally. This does not independently verify the chain transaction or approve refunds/credits; the trusted checkout verifier remains the evidence source, and the documented manual reconciliation policy remains a release gate.
