# Website SOL / SPL-USDT checkout candidate: API and private verifier
Source-only candidate. Nothing here enables actual payments or changes the original database.

## API contract
All successful authenticated responses are no-store.
- GET /api/v1/web-subscriptions/settings, includes pending_order_id scoped to authenticated owner for a currently valid pending order.
- POST /api/v1/web-subscriptions/orders: currency and UUID idempotency_key only.
- GET /api/v1/web-subscriptions/orders/{UUID}
- POST /api/v1/web-subscriptions/orders/{UUID}/verify: empty body or {}, never a client-supplied payment proof.

Amounts returned as exact decimal strings: total_amount in base units, amount in display units. Order fields include immutable currency, mint, 30 days, expiry, status, and access expiry. Test orders never expose a payment link, recipient or reference. A disabled tariff remains disabled for new purchases; replay of the exact old idempotency key returns its fixed order. The service revalidates the quote before persisting a new order. Expired checkout can still be checked for possible late-receipt reconciliation.

## Configuration boundary
Absent feature flags = route disabled. Staged fixtures use isolated SQLite, ENVIRONMENT=test, POTAPOFF_WEB_SUBSCRIPTION_ENABLED=1, POTAPOFF_WEB_SUBSCRIPTION_TEST_MODE=1, POTAPOFF_LOCAL_WEB_CHECKOUT_TEST_MODE=1, explicit POTAPOFF_WEB_SUBSCRIPTION_ORIGIN, injected test price policy and verifier, and mainnet flag absent/0. Test providers must not be attached to a production app. The price provider returns (integer units, fixture public address) from local isolated pricing. Browser verify never supplies receipt evidence.

Before any actual payment acceptance, require independent review, real DB migration/restore rehearsal, shared Redis quota, exact public HTTPS origin, independent randomly provisioned verifier key (same backend and Next secret, never NEXT_PUBLIC), an explicit internal service URL ending /api/internal/web-subscription-verify and explicit operator-approved HTTPS Solana RPC. Actual deployment must block the internal verifier at public ingress (401/404 without forwarding); the only caller is the private backend. Enable only after end-to-end staging and receipt/reconciliation acceptance. Do NOT activate these flags for local fixture work.

Private verifier uses the existing chain-decoder with finalized raw and parsed transfer matching, expected exact balance delta and SPL mint, full mainnet genesis hash (https://solana.com/developers/docs/payments/agentic-payments/x402), a 12s RPC deadline, 3-page/20-transaction cap, no redirects and no rate-limit retry. On backend, 5/account/min and 30/global/min plus Redis shared quota are required for verifying real payments. Unavailable/budget-exhausted is 503 (retry later), not a claim that no payment exists.

## Verification
- 40 Node tests (34 existing Solana Pay tests + 6 new private adapter and budget tests); RPC replies mocked.
- Targeted TypeScript noEmit pass.
- Canonical HTTP tests on create_app, auth and isolated test DB, no external RPC.
- Disposable PostgreSQL 16 rehearsal passed; production migration, deployment, actual signed payment, and real public ingress acceptance not performed. No real funds used.
