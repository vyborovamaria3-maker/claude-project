# Engineering audit report

The production decision is **NO-GO**. This report records implemented changes
and verified fixture results. It does not certify every repository subsystem
or production deployment. The owner confirmed that independent external backup
storage is unavailable. No production migration, queue purge, live account
login, data reconciliation or deployment was performed.

The audit started from main `e9b2407f93e2123ef2596ce0caa4df3dc21bb12e`.
It independently reviewed PRs #410, #412, #418 and #420 and issues #413,
#415, #416, #417, #419 and #421. Earlier #392 results concern another candidate.
They are not reused as proof of this candidate's correctness.

| Area and confirmed finding | Status | Change and evidence |
|---|---|---|
| Replayed wallet-link counts and concurrent stale overwrites | FIXED AND VERIFIED | #420 derives distinct tokens, exact first interaction and canonical pairs. PostgreSQL transaction locking fences overlapping refreshes. Seven focused tests passed. |
| First calibration bucket crashes on unset defaults | FIXED AND VERIFIED | #423 initializes counters. A new test reproduced the TypeError before correction. |
| Concurrent outcome/calibration updates and stale unknown contributions | FIXED AND VERIFIED | #423 makes outcome and calibration changes atomic, handles retraction and refreshes ORM state. Eleven combined PostgreSQL/SQLite tests passed. |
| Retired zero-count links still appear as current research relationships | FIXED AND VERIFIED | #426 filters retired similarity rows while retaining independent collector funding evidence. Both removal and preserved-funding cases were tested. |
| Slotted ETL payload serialization and cached date hydration fail | FIXED AND VERIFIED | #418 replaces missing `__dict__` access with `asdict` and restores cached datetime values. Cold/warm cache regression reproduced the date failure before correction. |
| Token ATH is overwritten by every current price, including invalid numbers | FIXED AND VERIFIED | #426 preserves the highest valid observed historical price/ATH and its date, updates on a new high and rejects nonfinite/nonpositive prices. Five cases reproduced corruption before correction. Six regressions cover declining/invalid prices, new highs and repeated refresh in one session. Existing observations are not rewritten. This is the stored observed high, not proof of a provider's complete all-time history. |
| Launcher Telegram dependency incorrectly classified as unused | FIXED AND VERIFIED | #410 preserves dynamic Tginvite imports through teleproto. Build and 160 tests passed. |
| Archived TG Collector client and vulnerable parser graph | FIXED AND VERIFIED | #424 pins teleproto, preserves v1 sessions and explicit proxy routing. Clean install, TypeScript and 127 real-PostgreSQL tests passed with no skips. Production audit reports zero vulnerabilities. |
| Implicit broker durability and unverified projection replay | FIXED AND VERIFIED | #418 explicitly configures durable queue/messages and prefetch one. The verified projection and transactional periodic wrapper use late acknowledgement. Real broker/worker failure tests passed. |
| Concurrent backup bundle publication | FIXED AND VERIFIED | #412 adds unique bundle IDs and publication that cannot nest a directory. Real concurrent PostgreSQL backup/restore passed in the first CI run. |
| Plaintext Redis backup moves the file onto itself | FIXED AND VERIFIED | The new Redis case reproduced the failure. #412 removes the redundant move. Fresh isolated PostgreSQL/Redis restore CI passed on the qualified source. |
| Worker lacks readiness probe and startup error repeats secret input | FIXED AND VERIFIED | #425 adds a local-worker pong check and hides validation input. Eight real-worker/policy/health tests passed, with seven configuration/health unit cases checked separately. |
| Incomplete repository dependency coverage and additional HIGH/CRITICAL graphs | FIXED AND VERIFIED | #426 adds clean installation and validated audit reports for all ten lockfile roots. MCP tooling, Mini App Bot API and Zod/resolver corrections passed their compatibility tests. The final locked scan has zero HIGH/CRITICAL per root. |
| Nineteen MODERATE Launcher transitive findings | IDENTIFIED, NOT FIXED | Solana/jayson reaches stream-json and uuid. The inspected web3.js import uses the browser RPC client and uuid.v4. This limited review is not an approved exception. No suppression or force downgrade was used. |
| Beat duplicates, lost periodic messages and completion outside service transactions | FIXED AND VERIFIED | #418 adds a PostgreSQL-fenced publisher and completion ledger for all seven periodic operations. Two actual Beat processes, replacement, lost fixture queue reconstruction and atomic duplicate/rollback cases passed. Arbitrary external tasks remain outside the allowlist. |
| RabbitMQ cold message-store recovery and delayed work | NOT VERIFIED | Restart persistence passed locally. Definitions export is not a queued-message backup. No live volume was copied. |
| Full source/provider/analytics acceptance | NOT VERIFIED | No live provider, paid account, wallet transaction or historical production backfill was used. |
| Complete production image exposure and unfixed CVEs | NOT VERIFIED | Applicable image gates passed their configured fixable HIGH/CRITICAL policy. Existing `ignore-unfixed: true` does not establish absence or approval of unfixed vulnerabilities. Every deployed service/broker image still needs inventory and qualification. |
| Independent off-host restore and production RPO/RTO | NOT VERIFIED | No external storage exists. Fixture copy/restore results do not establish production recovery. |
| Redis connection reused after a Celery event loop closed | FIXED AND VERIFIED | #418 scopes cache clients to one invocation and closes them on success and failure. A real Redis fixture reproduced the second-loop failure and passed cold, warm and cleanup checks after correction. |
| Confirmed periodic sends rolled back after a later publisher error | FIXED AND VERIFIED | #418 commits each confirmation separately. A received generation can repair an ambiguous send atomically with task effects. PostgreSQL replay and real RabbitMQ loss/replacement passed. Dispatch counts measure confirmed or received logical generations. Unobserved transport attempts cannot be counted reliably. |
| Production API could pass Compose health with unavailable stores | FIXED AND VERIFIED | #425 checks PostgreSQL and Redis within five seconds, with a seven-second curl deadline. A TLS fixture stopped and restored each dependency separately. Readiness returned 503 during loss and 200 on recovery while liveness stayed at 200. Both deadlines require load validation. |
| Provider JSON and counters could abort the entire metric transaction | FIXED AND VERIFIED | #426 reproduced invalid PostgreSQL JSON, integer overflow and null price payloads. Nested nonfinite floats become null. Invalid numeric observations and non-integer or out-of-range counts are omitted from typed fields. No historical rows are rewritten. |
| Audit error or inconsistent package severities could pass on zero totals | FIXED AND VERIFIED | #426 checks npm v2 findings against all severity counts and rejects an error or failed exit with no findings. Two new regressions failed before the fix. All six policy tests passed locally. |
| Existing localhost staging identifies different builds | NOT VERIFIED | Read-only TLS checks on ports 28443 and 28444 returned 200 for Launcher and Admin readiness. Their reported build IDs start with `e657e0d6` and `1f44b728`. Neither proves a complete rehearsal of #426. No running stack was replaced. |

No finding has status ACCEPTED RISK. Passing a severity threshold does not
silently accept the remaining findings.

The work is split for review

| Plan stage | PR | Scope |
|---|---|---|
| A | #420 | Wallet-link determinism, transaction concurrency and regressions |
| B | #410 and #424 | Independent Launcher and collector client migrations |
| C | #418 | Durable broker policy, periodic outbox/completion and actual Beat/worker recovery |
| D | #412 | Independent-store tools and backup publication corrections |
| E | #423 | Outcome and calibration integrity |
| F | #425 | Worker health, API readiness, graceful shutdown and startup redaction |
| G | #426 | Combined source, repository-wide dependency gate and final CI qualification |

The review stack is #420 → #423 → #418 → #425. Dependency and backup PRs are
independent. The integration candidate combines these branches without merging
main. Its check results must be evaluated on its own complete source SHA.

| Local verification | Result and limit |
|---|---|
| Backend baseline on the ETL correction | 358 passed, three PostgreSQL cases skipped in the generic run. Those cases passed separately in the actual PostgreSQL rehearsal. |
| Integrated backend before observed-high follow-up | 381 passed, nine infrastructure cases skipped in the generic run. All eight PostgreSQL cases passed in the dedicated rehearsal and the actual broker/Beat case passed separately. Two dependency deprecation warnings remain. |
| ETL replay and PostgreSQL concurrency | Seven passed, including repeated tokens, removal, inflated counters, first interaction, two workers, loaded stale objects and full collection rollback. |
| Outcome and ETL integrity | Eleven passed on temporary PostgreSQL 16/SQLite. Five advanced-intelligence/outcome cases passed separately. |
| TG Collector | Clean npm ci, strict TypeScript, 127 tests passed with PostgreSQL and zero skips. Session fixtures contain synthetic keys only. |
| Launcher | Full production build and analytics regressions passed. 160 Tginvite tests passed in 20 files, including session compatibility and owner isolation. |
| RabbitMQ/Redis/PostgreSQL recovery | Broker restart, duplicate delivery, unacked worker death, replacement, database interruption/retry and result-store loss passed. |
| Periodic ledger and Beat | All seven operations passed duplicate/rollback checks. Real PostgreSQL tests covered concurrent metric creation, publisher fencing, durable failed-publication intent, locked work, bounded blocking and health. Expanded real Beat/worker/lost-queue rehearsal plus unit regressions passed 13 cases in 88.58 seconds. |
| Wallet reconciliation preview | Two SQLite cases verify inflated existing rows and missing pairs without writing rows or allocating IDs. Eleven combined ETL/outcome PostgreSQL cases passed again after extracting the shared pure derivation. |
| Final observed-high source | 387 backend tests passed, nine infrastructure cases skipped in the generic run and passed separately. Fourteen combined actual PostgreSQL/SQLite cases passed after the high-price correction. Ruff app/tests and mypy on 157 files passed. |
| Worker readiness and redaction | Eight policy/real-worker/health cases passed. Ruff passed for backend app/tests. Mypy passed for 151 files. |
| Infrastructure | Compose configuration rendered successfully. Worker health parameters and two-minute shutdown grace were inspected. Actionlint and shell syntax checks passed for changed workflows/scripts. |
| Mini App | Reused the reviewed #392 schema/resolver and maintained bot changes. Two frontend cases, strict types and build passed. Three bot behavior/redaction cases and one loopback form/multipart transport case passed. |
| MCP | Clean locked install, native SQLite, TypeScript build and five compatibility cases passed. Outbound connections were disabled. Core server schemas, synthetic read-only data, Perplexity's scoped Zod change and reviewed CLI entrypoints were checked. |
| Windows backup helper | Native PostgreSQL 16 dump/restore passed with synthetic data, special-character URI credentials, SHA-256, paired retention and tamper mismatch. This is not off-host recovery. |

The expanded dependency inventory contains 27 manifests and ten npm lockfiles.
Locked production audits report zero HIGH/CRITICAL in each root. Remaining
counts are one MODERATE in cockpit tooling, five MODERATE/one LOW in MCP,
three MODERATE in Memecoin, nineteen MODERATE in Launcher and twenty-one
MODERATE in SolSub. The other five roots reported zero vulnerabilities.
Counts are per graph and must not be summed as unique advisories.
No remaining finding is an approved risk exception.

MCP BrowserMCP 2.5.0 and Nx 24.1.1 are deliberate major-version choices.
The SDK is pinned to 1.32.3. Perplexity's Zod override is scoped to its package
and verified through the actual stdio protocol and nonempty input schemas.
Live browser-extension and provider behavior remain unverified. See
[repository dependency coverage](REPOSITORY_DEPENDENCY_COVERAGE.md).

The two-minute worker shutdown grace is a provisional choice. It needs review
against representative task duration and measured load. The local recovery
rehearsal took about 54–56 seconds. This is not a production RTO.

The new periodic publisher coalesces missed intervals into the current UTC
interval and may dispatch on its first healthy tick. Its 120-second resend,
ten-dispatch blocking bound and one-hour stuck-work health threshold are
explicit operational choices. Migration `0030_periodic_outbox` and coordinated
worker/Beat rollout require approved deployment. No migration was applied to
existing databases. See [periodic recovery](PERIODIC_OUTBOX_RECOVERY.md).

All required GitHub jobs must complete before CI can be reported successful.
The branch-specific failures caused by an independent unremediated dependency
graph are retained in the audit history. Integration checks, actual source SHA,
run URLs and final conclusions are recorded in the PR and evidence packet.
No tests, audit policies, Trivy gates or linters were disabled.

The existing final-image Trivy policy uses `ignore-unfixed: true` with
HIGH/CRITICAL severity. Passing that policy does not establish zero CVEs and
does not constitute approval of unfixed vulnerabilities. Complete unfixed-image
exposure and deployment-specific residual risk remain NOT VERIFIED. The new
ten-root npm gate rejects every reported HIGH/CRITICAL without an exception.

The initial combined source `55aaed408b29894e3fc1aea0dc5968109ea28598`
completed 43 successful checks. One conditional Security Lock Refresh check
was skipped. Subsequent dependency fixes and the new audit matrix require
their own complete CI run. The old pass is not used to certify newer source.

The expanded dependency-gate source `06d36718fdb932630b765370d9d26b08653cb098`
subsequently completed all 25 active workflow runs successfully, including the
ten-root audit matrix, backup restore, security/image scans, predeploy and
actual broker recovery. One conditional workflow was skipped. The later
preview and periodic-ledger changes require a new exact-source CI result.

An earlier code qualification completed on
`912137516e869a9499a687fab8c2a63eb593fd29`, with base main still
`e9b2407f93e2123ef2596ce0caa4df3dc21bb12e`.
All 25 active workflow runs and all 53 active checks succeeded. The only
skipped check was conditional Security Lock Refresh. There were no running,
queued, failed or cancelled checks when qualification was recorded.
This includes [predeploy, migration and production-image checks](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/52809537751),
[Security Gates](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/52809537723),
[all ten locked dependency roots](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/52809537586),
[actual Celery/Beat recovery](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/52809537580),
[independent-store fixture restore](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/52809537651)
and [PostgreSQL/SQLite WAL full restore](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/52809537686).
The subsequent head `0666fd53` also passed all 53 active checks. Repeating the
broker exercise locally still exposed an intermittent confirmation failure.
The current changes require fresh CI. See [PR #426](https://github.com/vyborovamaria3-maker/claude-project/pull/426)
and the evidence packet for the exact tested head and workflow results.

The follow-up generic backend run passed 393 tests with two deprecation
warnings. Its 15 infrastructure skips were covered by dedicated runs.
The dedicated suites passed 19 PostgreSQL/SQLite cases and a separate
19-case suite including actual RabbitMQ, Redis, PostgreSQL, Celery, Beat
and localhost TLS. Ruff and mypy passed on the integrated backend.
The disposable TLS test ran Alembic up, down to `0029_tg_dataset_ckpt` and
back to heads on an empty fixture. This exercise must never be used to
drop ledger rows in a live environment.

The predeploy workflow now starts both release image entrypoints with
isolated stores on a Docker internal network. It checks the root Launcher
pages, CI build identity and Mini App configuration through the API.
This covers the selected root UI. The legacy frontend remains outside release.
Real provider, payment and operator acceptance remain separate gates.
PR #426 remains a draft and GitHub requires review. No merge was performed.

| Store | Repository mechanism | Production evidence and RPO/RTO |
|---|---|---|
| Product PostgreSQL and Admin PostgreSQL | Central dump/restore contracts and restricted-role CI | NOT VERIFIED for independent production recovery |
| Node Intelligence, Memecoin and SolSub PostgreSQL | #412 shared dump, checksum, optional age and Rclone, isolated restore | NOT VERIFIED for deployed source, schedule, retention and off-host restore |
| X Collector PostgreSQL | Existing Windows dump, SHA-256, optional Rclone byte checks and retention | NOT VERIFIED for live schedule and independently encrypted destination |
| Telegram Collector PostgreSQL | Existing backup/restore scripts with checksum and optional transfer | NOT VERIFIED for live schedule and independent encrypted destination |
| Launcher/Python Intelligence SQLite | Existing online WAL-safe backup mechanisms | NOT VERIFIED for each deployed source and independent recovery |
| Optional bot and Mini App SQLite | Deployment and data ownership require confirmation | NOT VERIFIED |
| Redis application state | #412 RDB tooling and isolated restore checks | NOT VERIFIED for deployed ACL/config/topology and independent backup |
| Redis result DB 1 for the projection | Discard/reconstruct metadata with worker and result-consumer restart | Fixture tested. Production RPO/RTO NOT VERIFIED |
| RabbitMQ and Beat | Durable restart plus PostgreSQL-fenced outbox/completion ledger for seven periodic operations | Concurrent Beat, replacement and lost fixture queue reconstruction passed. Cold irreducible message restore, arbitrary delayed work and production RPO/RTO NOT VERIFIED |

Changed file groups are the ETL/outcome services and tests, Celery
configuration/task/probe and recovery tests, dependency manifests and lockfiles,
Telegram imports and transport/session tests, shared backup scripts and
concurrency regression, Compose worker health and the corresponding workflows.
Each PR contains the exact diff and rollback notes.

Rollback must preserve source dependencies in the stack. Revert package/import
changes together. Before changing acknowledgement behavior, inspect in-flight
deliveries and restart only reviewed workers. Existing backup archives remain
readable. Data rollback or historical correction requires an independently
verified backup and an approved isolated before/after report. No automatic
production backfill was introduced.

Detailed evidence and procedures are in
[wallet-link reconciliation](WALLET_LINK_RECONCILIATION.md),
[outcome integrity](INTELLIGENCE_OUTCOME_INTEGRITY.md),
[Telegram migration](TELEGRAM_CLIENT_MIGRATION.md),
[Launcher dependencies](LAUNCHER_DEPENDENCY_REMEDIATION.md),
[broker recovery](CELERY_PROJECTION_RECOVERY_RUNBOOK.md),
[periodic ledger recovery](PERIODIC_OUTBOX_RECOVERY.md),
[backup audit](BACKUP_AUDIT_FOLLOWUP_20261230.md) and
[worker hardening](WORKER_PREDEPLOY_HARDENING.md).
