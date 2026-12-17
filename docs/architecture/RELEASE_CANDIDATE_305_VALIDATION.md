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
