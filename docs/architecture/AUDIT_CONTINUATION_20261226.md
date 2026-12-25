# Audit continuation — 2026-12-26

Scope: fresh review of `vyborovamaria3-maker/claude-project`, followed by isolated Launcher ETL fixes based on `main` commit `3a77eebf2efb174e6ee885bc43071a02301f5ac9`. This is a scoped continuation, not a new certification of the entire monorepo.

## Fixed in this change

| Priority | Confirmed defect | Result |
| --- | --- | --- |
| P1 | `fetch_pumpfun_tokens` reads `__dict__` from `TokenSourcePayload`, a slotted dataclass. Any nonempty cold-cache response raises `AttributeError`. | Serialize with `dataclasses.asdict`; preserve the existing cache key, shape and TTL. |
| P1 | `add_token_metric` reads `__dict__` from slotted `TokenMetricPayload`, preventing metric insertion. | Build the ORM row with `asdict`; dates and nested JSON reach the database. |
| P1 | JSON cache reads reconstruct date strings without converting them back to `datetime`. A warm-cache token sync can fail at the database DateTime bind. | Parse creation/migration dates on cache reads; missing/null dates remain null. |
| P1 | `sync_wallet_links_and_top_wallets` adds the same token again on every full scan. In a disposable SQLite reproduction, one actual shared token became counts 1, 2, 3 and a reported cluster after three runs. | Derive each supported pair's count from distinct token participation in the current scan. Repeated trades and retries cannot inflate it; existing annotations are retained. |

Source: [`etl.py`](../../solana-launcher/backend/app/services/etl.py). Behavioral regressions: [`test_etl_payloads.py`](../../solana-launcher/backend/tests/test_etl_payloads.py).

The wallet correction applies to pairs supported by the current trade scan. This change does not erase stored links whose evidence is now absent, change the cluster threshold, or establish common ownership/insider activity from shared participation. Historical-link ownership and deletion policy require a separate review.

## Verification

- Ten new offline regressions cover provider list/envelope responses, real JSON cache serialization, missing/null/ISO dates, SQLite persistence, two successive collection runs, transaction rollback, repeated wallet refreshes, distinct-token counts and repair of inflated supported links.
- Before their corresponding fixes, six of the first eight regressions and both wallet-link regressions failed on the confirmed defects.
- Final full backend suite: **364 passed**, 15 existing dependency/deprecation warnings (48.13 seconds). All ten new regressions passed.
- Ruff over `app tests`: passed. Mypy over all 150 application files: passed. Strict Mypy for `app/services/etl.py`: passed. Compileall: passed. Alembic reports one head, `0029_tg_dataset_ckpt`; no migration was applied.
- Local runtime: Python 3.12.16; dependencies installed from the backend's `pyproject.toml` with its dev extras. `socksio` was installed only in the temporary test environment to support this executor's inherited SOCKS proxy; no dependency file was changed for that environment requirement.
- New tests use an in-memory Redis double and disposable SQLite. These checks do not prove live Pump.fun/Birdeye compatibility, Redis availability, PostgreSQL concurrency, production backup/restore or deployed coverage.

## Current integration state

GitHub API and the fresh Git checkout were checked on 2026-12-26:

- `main` is protected and exposes seven required check contexts. Approval requirements and administrator bypass enforcement were not independently inspected in this pass.
- [PR #305](https://github.com/vyborovamaria3-maker/claude-project/pull/305) remains open/Draft at `0658fae8b01cbb7288d7b7da1b50775f892f47d1`; GitHub reports `mergeable=false`.
- The release candidate is 188 commits ahead and 10 behind current `main`. For that exact head, the API returned zero check runs, zero commit-status entries, zero workflow runs and zero reviews. Empty/pending status is not a successful CI result.
- This repair branch targets current `main`; it does not integrate or modify PR #305. The release candidate needs a reviewed synchronization and fresh checks before any release decision.

## Confirmed open work

| Priority | Area | Evidence and next step |
| --- | --- | --- |
| P1 | SolSub cancellation/access mismatch | `solana-subscription-service/apps/api/src/routes/webhook.routes.ts` sets every subscription to `CANCELED` for `/cancel`, while `routes/premium.routes.ts` grants access only for `ACTIVE` rows with a future `endsAt`. A paid period therefore becomes inaccessible immediately. Define cancellation versus entitlement semantics and test the paid-through boundary. |
| P1 | Browser token exposure | Launcher `components/PasswordLoginForm.tsx`, `components/PublicLandingPage.tsx` and `app/telegram-intelligence/page.tsx` still write/read the access token in localStorage. Continue migration toward the existing server/cookie session path with login/logout regressions; no XSS exploit was attempted. |
| P1 | Premium data honesty | SolSub `routes/premium.routes.ts` still returns a literal 12.42 SOL balance, demo transactions and fixed risk flags. Keep the paid API/UI explicit about unavailable/provider/demo data before enabling this product path. |
| Release gate | Recovery and live acceptance | Fresh exact-head integration CI, approved payment/staging validation and real off-host restore evidence remain separate acceptance work. Backup PRs #386/#369/#363 already exist; do not treat their presence or a runbook as proof of a real restore. No production host, account/session, wallet or live provider was used in this pass. |

No release readiness or production deployment is claimed by this continuation.
