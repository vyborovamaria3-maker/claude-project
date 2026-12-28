# Local website subscription regression review

This source candidate is disabled by default. It introduces separate SOL and
SPL-USDT quotations for a 30-day ordinary website subscription, immutable
orders, authentic chain receipt matching and a globally unique payment claim.
Only the fixture tests below are enabled in CI or on a developer machine.
Do not use a production DB, payment RPC/key, real wallet or customer data.
The Telegram Mini App test profile remains zero-cost DEMO-only.

## Run focused tests

With the project's normal Python test dependencies and launcher JS dependencies installed:

```sh
(cd admin-site && python -m pytest -q tests/test_telegram_test_demo_session_only.py tests/test_website_prices_store.py tests/test_security_v2.py tests/test_subscription_admin_frontend.py)
(cd solana-launcher/backend && python -m pytest -q tests/test_web_subscription_candidate.py tests/test_web_subscription_http.py tests/test_subscriptions.py tests/test_subscription_settings_api.py tests/test_subscription_settings_update_schema.py tests/test_subscription_internal_access.py)
(cd solana-launcher && npx --no-install vitest run --config web-verifier.vitest.config.mjs)
node tools/website-subscription-review/typecheck.cjs
node tools/website-subscription-review/web-flow.cjs
```

The last driver uses installed jsdom/React dependencies, a disposable DB, real
application routers and a local subprocess bridge with simulated receipts.
It does not contact the network. The optional PostgreSQL verifier assumes an
empty, disposable fixture-only instance on 127.0.0.1:5432, in a private,
network-disabled namespace, with no port publishing. Use the fixed synthetic
role/public-only DB in the helper, set POTAPOFF_EMPTY_DISPOSABLE_PG_FIXTURE=1
inside that namespace, add the candidate backend to PYTHONPATH, and run
pg_stage.py. It will refuse a nonempty public schema.
This tests 0035-shaped migration/backfill, rollback protection and concurrency;
it is not a full production backup/restore rehearsal.

The ordinary Admin branch still requires password and MFA step-up for prices.
In the explicitly marker-gated local Telegram TEST profile, only the exact
DEMO PUT endpoint is exempted after an already MFA-verified admin login.
Price fields remain separate and test-only. New production routes and
frontend entries are opt-in and must remain off until separately reviewed.
See the launcher WEB-SUBSCRIPTION-ROUTES.md and backend WEB-SUBSCRIPTION-STAGING.md.
