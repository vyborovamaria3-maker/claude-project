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

PR #388's exact dependency/ETL head has 35 successful GitHub checks and one conditional skip. PR #389's `61f0a5d1` has 26 successful checks. The combined candidate requires its own exact-head checks; earlier green results are not inherited. Keep the release candidate Draft until those checks and the remaining operator acceptance gates complete.

## Browser-fixture isolation follow-up

On integrated head `deb80eb8`, the real PostgreSQL notification-outbox rehearsal and frontend build passed, but the Market Overview browser scenario timed out waiting for its mocked `local` source. The scenario allowed Service Workers while its neighboring mocked checkout/SearchBar scenarios already blocked them. Playwright's page routes do not intercept Service Worker fetches, so the production worker can let real fallback responses replace the fixture.

An isolated loopback browser probe confirmed the bypass: with a controlling pass-through worker, the request reached the server and the page mock received zero calls; with workers blocked, the mock received one call and the server was not reached. The Market Overview scenario now blocks workers in its own browser context. Production worker/cache behavior, quote expiry logic, all freshness assertions and CI gates are unchanged.

The original and corrected Market Overview scenarios both passed locally on available Chromium 153.0.8010.0 against the standalone production build; the local probe explains why a successful run without worker control does not establish fixture isolation. This alternative local binary does not certify CI's pinned browser. The corrected scenario must pass on the new integrated head in CI, including the initial quote, visible stale warning after 31 seconds, refresh and removal of the warning without an extra request.

CI's pinned-browser `accessibility-and-performance` job passed on follow-up head `9abd1459`, confirming the corrected Market Overview scenario along with the remaining browser/accessibility/performance checks. Later code changes still require fresh exact-head checks.

## Social upload boundary follow-up

Review found that the new social proxy's 64,000-byte check occurred after `request.text()` had consumed the complete upload. The route now rejects an oversized declared length before reading and counts bytes while consuming any remaining stream, canceling immediately at the limit. Missing or misleading lengths cannot bypass the bound; interrupted reads fail with sanitized 400 responses before an upstream call.

Before remediation, four new regression cases failed: absent/underreported length streams were drained past the limit, an oversized declared upload stalled waiting for content, and an interrupted stream escaped as an exception. All 16 session/proxy cases now pass, including exact-limit split UTF-8. Strict TypeScript, targeted lint, the full combined production build and the standalone HTTP rehearsal passed. The HTTP rehearsal covers both fixed-length and actual chunked oversized requests and verifies zero additional backend calls. The same source/tests are carried into PR #389 so the standalone fix and integrated release agree.
