# Release candidate continuation — 2026-12-26

Integrated current main `3a77eebf`, ETL/security PR #388 (`a4092d5a`) and session/paid-access PR #389 (`61f0a5d1`) onto PR #305's existing head `0658fae8`. This is a candidate branch update, not a main merge or deployment.

## Integration decisions

- Resolve the X Collector lockfile collision in favor of main's existing `ws` 7.5.16/8.23.4 pins, matching the merged overrides; locked installation and strict X TypeScript pass.
- Preserve the release candidate's navigation prefetching and full performance/payment regression commands, adding the new session regressions to them.
- Preserve batched subscription maintenance and the transactional notification outbox. Canceled paid periods expire through that same atomic path, with exact-period fencing and one durable notification per period. Added offline fencing cases and a disposable-PostgreSQL canceled-expiry/renewal case; the PostgreSQL case remains gated to its exact CI-only DSN.
- Keep all existing staging/payment, independent review, backup/restore and deployment gates. No risk acceptance or production action was added.

## Local evidence for the combined code

| Check | Result | Limits |
| --- | --- | --- |
| Python backend suite | 430 passed, 8 skipped | Disposable PostgreSQL concurrency cases skipped locally |
| Backend Ruff/Mypy | Passed; Mypy checked 152 app files | Two existing test import blocks normalized for current Ruff |
| Alembic graph | One head: `0035_subscription_order_audit` | No database migration applied |
| SolSub API | 43 passed, 1 skipped | Real PostgreSQL outbox rehearsal skipped locally |
| SolSub typechecks/builds | API/web/bot/shared passed | No deployed service or live payment used |
| Launcher | Full combined analysis/strict TypeScript/production build passed | Existing broader live/browser acceptance is separate |
| Production session HTTP rehearsal | Passed | Disposable loopback backend and standalone frontend only |
| X Collector | Strict TypeScript passed; initial full run 378 passed / 10 failed | Nine browser paths require unavailable Chromium; one timezone-sensitive test passed on UTC retry |
| X environment retries | Social outbox 3/3 passed under UTC; archive SQL path reached browser setup when TMPDIR used workspace storage | Local default /tmp was below the unchanged 5 GiB archive reserve; browser download endpoint returned 403 |

PR #388's exact dependency/ETL head has 35 successful GitHub checks and one conditional skip. PR #389 and this combined candidate require their own exact-head checks; earlier green results are not inherited. Keep the release candidate Draft until those checks and the remaining operator acceptance gates complete.
