# LIVE_TESTS — TG Collector / Cross-source Intelligence

Audit register started **2026-10-22** on `audit/tg-collector-sprint0-20261022`. This file distinguishes **source inspection**, **offline tests** and **actual live validation**. No tests were executed as part of this documentation-only sprint-0 audit: all execution statuses below are `NOT RUN`. Historical README/CI claims are references to existing test infrastructure, not evidence that the *current head* is green.

## Verification matrix

| Component | Test method / entrypoint | Required environment | Status 2026-10-22 | Evidence / follow-up |
| --- | --- | --- | --- | --- |
| TG TypeScript | `cd tg-collector && npm ci && npm run typecheck` | Node 22; dependency install | NOT RUN | Capture stdout, Node version and exact SHA. |
| TG unit/integration | `cd tg-collector && npm test` | Disposable PostgreSQL; no real Telegram account | NOT RUN | Test suite includes `tests/*.test.ts` and `tests/integration/*.test.ts`. |
| Clean and upgrade migrations | `npm run migrate` against **disposable** clean and copied legacy fixtures; negative checksum test | Disposable, separately named TG PG database | NOT RUN | Never migrate laptop source DB as an audit probe. Verify schema_migrations checksums. |
| MTProto auth/session | `npm run smoke:mtproto` | User-owned dedicated Telegram test session, permitted public channel and explicit operator approval | NOT RUN | Account/network test is intentionally separate from CI. Never upload .tg-session/2FA or credentials. |
| History checkpoint/restart | Controlled stop mid-page, restart, verify cursor, source peer and coverage flag | Disposable TG database and public test source | NOT RUN | Include full-history plus live polling interleave. |
| Entity/evidence lifecycle | Offline backfill + `npm run analyze:refresh` on fixtures | Disposable TG database, worker stopped | NOT RUN | Confirm delete/edit/retraction and full vs partial coverage. |
| Token identity and ticker | Resolver fixtures; `npm run tokens:resolve -- --limit=...` only if explicitly approved | Offline fixtures first; network RPC may cost money | NOT RUN | Check `solana-mainnet`→`solana:<mint>`, invalid mint layouts and ambiguous tickers. |
| Duplicate posts/clusters | Integration test 100 normalized identical messages | Disposable PG dataset | NOT RUN | 100 observations, one exact-copy cluster, no inflation of independent signals. |
| Market snapshots | `npm run market:refresh -- --limit=...` | Approved DexScreener access; separate test DB | NOT RUN | Snapshot time/provider quality and rate limits; do not infer historical prices. |
| Market outcomes | `npm run market:outcomes -- --limit=...` | Fixture snapshots with known time coverage | NOT RUN | Assert pending/insufficient_data/complete, no future-leaking price substitution. |
| Velocity/first mentions | `npm run analyze:refresh` + SQL assertions | Disposable database with timestamped multi-channel fixtures | NOT RUN | 5m/15m/1h/6h/24h, proper event time, coverage status, `z_score` remains NULL until implemented. |
| Channel score | `npm run analyze:refresh` + SQL assertions | Sources with <5 and >=5 valid outcomes | NOT RUN | Composite NULL for insufficient samples, verify complete inputs and traceable contributing outcomes. |
| Backtest | `npm run backtest:run -- --from=2025-01-01 --test-start=2025-07-01 --to=2025-10-01` against a **synthetic** fixture | Disposable PG with known historical outcomes | NOT RUN | Holdout, no-peeking and source/outcome join tests; no profitability claim. |
| DB growth metrics | `npm run db:metrics` | Disposable PG | NOT RUN | Confirm snapshots/index sizes and runtime cost. |
| TG web/API | `solana-launcher/tests/tg-collector-graph-smoke.mjs` and local access tests | Local test Next.js and isolated TG DB | NOT RUN | Exercise graph evidence click-through, auth, localhost controls. |
| Cross-source canonical timeline | `npm --prefix intelligence run check` plus isolated token-timeline integration test | Node 22, disposable PG/SQLite, opt-in test flags | NOT RUN | Fixtures alone do not prove live X/TG/Blockchain verified-token emitters. |
| Worker failure/monitoring | Stop/restart test, FloodWait fixture, heartbeat age and queue inspection | Disposable TG DB, optional test Telegram account | NOT RUN | No bypassing Telegram limits. |
| Backup and recovery | `npm run backup` plus `npm run backup:verify` against disposable backup | Isolated DB, pg_dump/pg_restore/bash | NOT RUN | Verify off-host and restore separately when operator approves. |

## Required evidence for changing NOT RUN → PASSED / FAILED

For each run record:

- UTC time, branch and **full commit SHA**, worker/runtime version, command, fixture or anonymized source scope.
- Whether it was unit, integration, isolated DB, live Telegram, paid RPC, UI, or end-to-end.
- Exit code, sanitized log/CI URL, relevant row counts and expected vs actual assertions.
- Connection target identity (nonsecret DB name only); ensure no production mutation.
- Reviewer/owner, known coverage limits, observed failure and remediation PR.
- A test may be **PASSED offline** while the corresponding live validation stays **NOT RUN**. Do not collapse them.

## Safe execution order

1. Read-only source inspection and repository/CI status. Confirm local checkout matches audited commit.
2. Unit/typecheck checks, then disposable PostgreSQL migrations and integration tests.
3. Offline data fixtures for evidence, canonical links, outcomes, timing, baseline and scores.
4. Explicitly approved bounded external tests (MTProto, Solana RPC, DexScreener).
5. Controlled restart, delivery replay, backup/restore and UI tests.
6. Mark each independent test with actual results; publish aggregate readiness only after all required gates pass.

Related: [DATA_CONTRACTS.md](DATA_CONTRACTS.md), [KNOWN_GAPS.md](KNOWN_GAPS.md), [TG Collector README](../../tg-collector/README.md).


## Broader readiness evidence register — snapshot 2026-10-24

This is an **additional** inventory; it does not change the 2026-10-22 TG `NOT RUN` statuses above. `CI PASSED` is a separate verification dimension from `LIVE PASSED`. All external actions and production read/write tests listed here were **NOT RUN by this GitHub-only audit**.

| Component/gate | Offline or CI evidence actually observed | External/live status in this audit | Required next proof |
| --- | --- | --- | --- |
| X Collector code quality on `main` | [X Collector quality run](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/40070070244) `success` for `c3e5e1a3...` (not latest `8f79ce92` head) | **NOT RUN** | Controlled read-only account observation, provenance, rate/recovery evidence; exact new run SHA. |
| X Autoposting v2 | PR [#127](https://github.com/vyborovamaria3-maker/claude-project/pull/127) merged; its description explicitly says no real X action | **NOT RUN** | Dedicated authorized X test account; publication/ambiguous-state/manual-review and no-duplicate outcome evidence ([#175](https://github.com/vyborovamaria3-maker/claude-project/issues/175)). |
| TG collector | Main contains [#164](https://github.com/vyborovamaria3-maker/claude-project/pull/164) documentation and TG tests/workflows; standalone TG execution rows above are NOT RUN | **NOT RUN** | Permitted dedicated MTProto test session, stable peer ID, history/checkpoint/retraction, sanitized evidence. |
| Chain evidence and token identity | Code and disposable/saved receipt fixtures; native-to-canonical adapter work in open [#165](https://github.com/vyborovamaria3-maker/claude-project/pull/165) | **NOT RUN** | Approved capped RPC read, mint-layout verification, finality/provenance, unknown operations and evidence coverage. |
| Intelligence synthetic cross-source delivery | Dedicated offline suites documented in [Intelligence README](../../intelligence/README.md); [PR #167 Intelligence CI](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/40071746525) succeeded for PR head `f24e0e2d...` | **NOT RUN** | Verify three separate live producers, bounded supervised consumer, ACK-after-commit, timeline and retractions with logged proofs. |
| Security Gates on proposed PR #167 | [Run 40071746530](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/40071746530): **FAILED** for legacy-miniapp and subscription-service dependency audits; other checked security jobs passed | **No prod audit executed by this review** | Fix latest candidate head, rerun whole gate, compare to branch main separately ([#171](https://github.com/vyborovamaria3-maker/claude-project/issues/171)). |
| Backup + restore / deploy trust | Historical 2026-10-19 SSH failures in [KNOWN_GAPS](KNOWN_GAPS.md) | **NOT RUN** | Verify host fingerprint correctly, isolated dump/restore, SQLite WAL-aware backup, recovery timing ([#172](https://github.com/vyborovamaria3-maker/claude-project/issues/172)). |
| End-to-end user query / pilot | Proposed in [ADR-0002](ARCHITECTURE_DECISIONS/0002-token-intelligence-mvp-focus.md) | **NOT RUN** | Authorized API/UI scenario then independent usability/pilot metrics ([#177](https://github.com/vyborovamaria3-maker/claude-project/issues/177), [#180](https://github.com/vyborovamaria3-maker/claude-project/issues/180)). |

### Completion rule (all components)

Never promote “not tested” based on a merge, test-name existence, synthetic fixture, screenshot or a passing job for another commit. For **each** real run, append dated evidence containing: full `sha`, exact UTC timestamp, tested branch/config, bounded scope, authorization/owner, sanitized log or Actions URL, DB identity without secrets, expected and actual result, recovery/retraction assertions, and reason for any `FAILED` or `BLOCKED`. The GitHub-only documentation audit makes **no live-pass claims**.


## Post-merge CI-only verification — 2026-10-24 (not live)

[PR #165](https://github.com/vyborovamaria3-maker/claude-project/pull/165) merged after [PR #184](https://github.com/vyborovamaria3-maker/claude-project/pull/184) was integrated. Exact merged main SHA: `0bfd1c71c438d2f32a93652f4b6a2670c38d7b9b`.

- At feature head `6d310e1322a404fd4b40a8427774f059f8976555`, all 12 observed PR-triggered workflows completed **SUCCESS**, including Intelligence foundation, Intelligence CI, Native social token-link CI, Shared contracts, TG collector checks and security, X collector quality/monitoring and hygiene. No live X account, TG session, Solana provider, production DB or model was accessed in those CI suites.
- After the main merge, [main Intelligence foundation](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/40081855865), [native source evidence CI](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/40081855822), [shared contracts](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/40081855740) and [hygiene](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/40081855688) had already passed at observation time. Other main workflows were still running when recorded; re-check exact SHA and workflow before claiming they passed.
- Isolated regression asserts X/TG source PostgreSQL + blockchain SQLite → distinct destination PostgreSQL, explicit preverified mint evidence, edit tombstone, source-local transaction rollback, injected destination COMMIT failure/no source ACK, duplicate replay, source-specific active projection and occurred/known-at boundaries. This is a **synthetic saved-proof test**, not fresh RPC verification; legacy generic `queryTokenTimeline` is deliberately empty for evidence-only events and the dedicated read-only evidence endpoint returns typed separated lists.
- **Live verification statuses remain NOT RUN BY THIS AUDIT.** Operator must first confirm production-safe backups+restores, independent migrations, explicit source flags/accounts/provider budget and sanitized logs. See [#173](https://github.com/vyborovamaria3-maker/claude-project/issues/173) and [#175](https://github.com/vyborovamaria3-maker/claude-project/issues/175).

## P0 PR #212 review-recovery evidence — 2026-11-01 (CI only)

Snapshot recorded against exact reviewed commit
`54a763a04808e15def6d4a795609c3b8700f6e23`
on Draft PR [#212](https://github.com/vyborovamaria3-maker/claude-project/pull/212).
Source: GitHub Actions workflow conclusions on that SHA; **not** an
observation of the user's private physical production deployments.

| Gate | Result | Evidence | Remaining limitation |
| --- | --- | --- | --- |
| Restricted Admin PostgreSQL 17 startup/permissions | **CI SUCCESS** | [run 41309760568](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/41309760568) | Disposable PG17 test, not production Admin user/password |
| Product/Admin PG16/17 owner/ACL and SQLite WAL restore | **CI SUCCESS** | [run 41309760732](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/41309760732) | Synthetic objects/rows, not a real encrypted off-host archive |
| Backend migrations, Admin, frontend, Intelligence and production image builds | **CI SUCCESS** | [run 41309760757](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/41309760757) | Predeploy validation is not a production deployment |
| PR check completion | **18 SUCCESS, 1 SKIPPED** | Head above; Security Lock Refresh was skipped | Review-ready CI is not approval for production |
| Effective protection of GitHub `main` | **FAILED / BLOCKED** | 2026-11-01 read-only GitHub API `/branches/main`: `protected:false`; `/rulesets`: `[]` | Requires repo admin and blocked-merge demonstration, issue #170 |
| Real encrypted, durable off-host backup and full restore | **NOT RUN / BLOCKED** | No approved private backup/isolated host provided to this GitHub-only work | Need independent manifest digest, operator-run real-data restore, app smoke, measured RPO/RTO, issue #172 |

The additional operator gate in
[`P0_OPERATOR_RELEASE_GATES.md`](../operations/P0_OPERATOR_RELEASE_GATES.md)
and `solana-launcher/scripts/run-offhost-recovery-evidence.sh` is **proposed
source code**, not an executed real recovery test. Evidence from that tool
must remain outside the repository. Existing 2026-10-22 TG/live rows above
remain unchanged and NOT RUN where stated.


## P0 PR #212 latest CI-only recovery evidence — 2026-11-03

Snapshot against code-bearing Draft PR #212 HEAD
`0fa86e850a626b91ec79bf20ee00e319b399d0b2`. This is synthetic CI evidence,
not a live production test.

| Gate | Result | Evidence | Remaining limitation |
| --- | --- | --- | --- |
| PostgreSQL 16/17 + SQLite WAL full backup/restore | **CI SUCCESS, 3/3 jobs** | [ARCH-02 run 41664963069](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/41664963069) | Disposable fixture data, not production volumes |
| Role-aware PostgreSQL restore and owner/ACL fingerprint | **CI SUCCESS** | [ARCH-02 run 41664963069](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/41664963069) | No real production role inventory or credential cutover |
| Product/Admin semantic restore and sequence checks | **CI SUCCESS** | [ARCH-02 run 41664963069](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/41664963069) | CI sentinel rows and schema/sequence invariants only |
| Restricted Admin PG17 app smoke | **CI SUCCESS** | [run 41664963144](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/41664963144) | Disposable PG17, not production Admin DSN |
| X/TG/Blockchain producer → Intelligence integration | **CI SUCCESS** | [run 41664963149](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/41664963149) | Mocked RPC and isolated destination DB |
| Exact-head PR checks | **27 SUCCESS, 1 SKIPPED** | HEAD above; Security Lock Refresh skipped | CI success does not prove live deployment or off-host recovery |
| Effective protection of GitHub `main` | **BLOCKED** | Read-only API: `protected:false`, `/rulesets=[]` | Repository administrator action, issue #170 |
| Real encrypted off-host backup and restore | **NOT RUN / BLOCKED** | No approved private archive or isolated operator host accessed | Actual-volume restore, application smoke, measured RPO/RTO and operator sign-off, issue #172 |

All 7 inline PR #212 review threads were resolved by the PR author; recorded
review submissions remain COMMENTED and independent approval is absent. PR
#212 remains Draft and unmerged. No production database, credentials, live
backup, migration, role cutover or deployment was accessed or executed.

## Current integration PR #215 — 2026-11-05 (synthetic CI snapshot)

Current integration branch: `codex/architecture-hardening-20261105`. The source PR #212 is CLOSED UNMERGED and superseded by [PR #215](https://github.com/vyborovamaria3-maker/claude-project/pull/215), which is OPEN / DRAFT against current `main`.

At the exact head `b8c8b31342cf58350ec3cbbc04924a3f44fb5fa8` before this documentation update, GitHub reported 48 check runs: **1 SUCCESS, 1 IN_PROGRESS, 45 QUEUED, 1 SKIPPED, 0 FAILURE**. This was an incomplete snapshot; it is not a final CI result. The documentation commit changes the PR head, so all required checks must complete again on the new exact SHA.

New or integrated offline coverage in PR #215 includes:
- Intelligence inbox payload fingerprint collision/replay handling, migration 017 and bounded legacy fingerprint backfill.
- Source producer → consumer synthetic integration for X, TG and Blockchain using isolated databases and mocked RPC.
- PostgreSQL 16/17 role/ACL restore rehearsal and SQLite WAL restore checks.
- Admin preprovisioned PostgreSQL startup and restricted-role app smoke.
- Compose shutdown safety tests: ordinary shutdown preserves volumes; destructive volume removal requires exact explicit confirmation.
- New `intelligence/tests/outbox-health.test.mjs` tests for read-only SQLite/PostgreSQL outbox health snapshots, pending age, last progress, retries, dead letters and conservative alert thresholds. The Intelligence workflow must pass on the latest PR head before this test suite is claimed as CI-passed.

The supervisor health records are local stdout only. They do not prove a Prometheus exporter, Alertmanager, webhook delivery, durable alert history or a Windows/systemd process manager.

**Live verification remains NOT RUN:** no real X account, Telegram MTProto session, Solana RPC, production source database, production server, encrypted off-host archive, live restore, credential cutover or deployment was used. CI fixtures and mocked RPC do not change those statuses. Issues #170–#175 remain open.


## P0 #172 database inventory and SSH/backup source audit — 2026-12-20 (not live)

Documentation-only/source-inspection record associated with PR [#368](https://github.com/vyborovamaria3-maker/claude-project/pull/368).

- Baseline `main` SHA inspected: `99e4b85caf899b7dfa8ad432fc2476b7b07b1883`.
- Inventory document: `docs/architecture/PHYSICAL_DATABASE_INVENTORY.md`.
- Inventory branch latest documentation SHA at this record: `908c88ba4859dbc7a9250d1f10248f23b6910cac`.
- Scope: Compose/environment/Prisma configuration, SQLite path/runtime references, Admin startup and deployment backup code, central backup workflow, SSH pin helper and off-host recovery wrapper.
- Result: ten core logical application stores/domains and two optional/local SQLite store candidates are documented. This is **not** a physical production instance count. Admin `audit.db` is a distinct configured SQLite store instantiated by Admin startup and is absent from the central four-artifact recovery bundle; a separate deployment-local snapshot path exists when the file is present. The scheduled central backup workflow invokes the remote backup script over pinned SSH but does not transfer the resulting artifact to an independent off-host destination.
- SSH trust source inspection: exact known_hosts host/port key and operator-provided SHA256 fingerprint are checked; `StrictHostKeyChecking yes` is retained. Synthetic positive/negative tests exist. This does not prove the current production host key or a successful live SSH session.
- CI-only evidence on earlier inventory commit `906189782859a50a7e5e886bd7356a6c555d7014`: [Repository hygiene run 50645106391](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/50645106391), [Security Gates run 50645106390](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/50645106390), and [Intelligence CI run 50645106443](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/50645106443) completed SUCCESS; [Security Lock Refresh run 50645106388](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/50645106388) was SKIPPED. These runs were for the earlier commit, not the final documentation-only branch head.
- The subsequent commits `42bec61`, `61ce6b7`, `0cedc86`, `48bd321`, and `908c88b` updated only `PHYSICAL_DATABASE_INVENTORY.md` and PR metadata. No current-head CI run is recorded for `908c88ba4859dbc7a9250d1f10248f23b6910cac`.

**Live status unchanged:** physical host/volume inventory NOT RUN; actual `trade.db` authority UNKNOWN; X Collector `x_collector` row-count ambiguity UNRESOLVED; current backup freshness/encryption/off-host durability NOT VERIFIED; real restore from an independently sourced encrypted off-host copy NOT RUN; application/credential recovery NOT RUN; measured RPO/RTO NOT MEASURED. No production host, database, SSH connection, credentials or backup archive was accessed by this source audit. Do not change any LIVE status to PASSED on the basis of this record.


### Admin SQLite/PostgreSQL runtime boundary clarification — 2026-12-20

A follow-up entrypoint audit refined the Admin state classification in PR #368. The production container starts `scripts/run_admin.py` → `app.main_admin:app`. `main_admin.create_app()` calls the base app factory (which constructs SQLite `AuditStore`/`ControlStore` at `ADMIN_AUDIT_DB`) and, when `ADMIN_STATE_POSTGRES_DSN` is configured, replaces those runtime stores with `PostgresAuditStore`/`PostgresControlStore`. The production Compose definition supplies `ADMIN_STATE_POSTGRES_DSN`; therefore the intended production mutable-state backend is Admin PostgreSQL. The SQLite file is a conditional fallback and migration-safety artifact, not an additional independent production DB in that configuration. The deploy script snapshots it locally when present before the migration/cutover path. Whether it contains unmigrated/stale rows still requires operator-side read-only comparison.

The inventory document now classifies the nine main application data domains separately from this conditional legacy/fallback SQLite file and two optional/local SQLite candidates. This is source-code interpretation only; it does not establish the actual production environment variables, live file contents, migration completeness or backup durability. Physical inventory and RPO/RTO remain NOT VERIFIED / NOT MEASURED.


## Admin audit/control SQLite backup expansion — PR #369 CI-only rehearsal — 2026-12-20

- Proposed code head: `e82a93307b23cb67347a636874a6f9dd4144ac58` in [PR #369](https://github.com/vyborovamaria3-maker/claude-project/pull/369).
- [ARCH-02 SSH pins and restore rehearsal run 50647531022](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/50647531022) completed **SUCCESS**. Its three jobs passed: pinned-SSH positive/negative tests; synthetic PostgreSQL 16/17 role-isolation restore; synthetic PG16/PG17 + SQLite WAL full backup/restore and corruption rejection. The latter now creates a disposable Admin app state, backs up `admin-audit.db`, validates required tables and row counts after isolated restore, checks representative audit/feature-flag/alert rows, and rejects a corrupted Admin SQLite artifact.
- On the same exact PR head, Repository hygiene, Security Gates, Intelligence CI, Mobile Responsive CI, Blockchain Settings V2, Social campaigns and blockchain evidence, TG Collector security/frontend quality, Frontend Quality CI, Full Backtest Audit and POTAPoff predeploy gate all completed **SUCCESS**. Security Lock Refresh was **SKIPPED**. Exact workflow conclusions are recorded against the SHA above.
- Scope is **synthetic CI only**. The test uses disposable containers and fixture data; it does not establish a real production Admin file, live backup schedule, off-host encryption/copy, real operator restore, application/credential recovery, retention or measured RPO/RTO.
- PR #369 remains OPEN and is not deployed. Existing central backups lack `admin-audit.db` and will be rejected by the proposed updated verifier until a new complete backup is produced after rollout.

**Live status unchanged:** no production host/database/credentials/backup were accessed; real off-host restore NOT RUN; RPO/RTO NOT MEASURED; operator inventory and independent sign-off remain outstanding.


## Superseding correction: Admin PostgreSQL is the production runtime authority — 2026-12-20

A deeper read of `admin-site/app/main_admin.py`, `admin-site/docker-compose.yml`, and `admin-site/deploy/production-deploy.sh` corrected the earlier interpretation of Admin `audit.db`.

- Production Compose supplies `ADMIN_STATE_POSTGRES_DSN`. The production entrypoint calls the base-app factory, then replaces SQLite audit/control/profile/task/session stores with PostgreSQL-backed implementations. Admin PostgreSQL is the intended production runtime state authority after cutover.
- `audit.db` is a conditional legacy/fallback SQLite migration source. The deploy procedure snapshots it locally when present, stops the old writer, migrates its rows to Admin PostgreSQL, then captures the post-migration PostgreSQL dump. It is not a tenth independent production database in the intended production configuration.
- The earlier PR #369 proposal to require `admin-audit.db` in every central daily backup was **superseded before merge**. It was removed because it could require an absent or stale/empty fallback file and misrepresent the production authority.
- Revised PR #369 head `aede3d73f81cb7c4a002e80530d14c618205b489` strengthens the Admin PostgreSQL recovery contract instead: seven required table-data entries and 18 critical columns covering audit, flags, alerts, analysis overrides, background tasks, security sessions and revoked sessions. Its updated synthetic fixtures seed representative rows through the actual PostgreSQL dump/restore path.
- The earlier CI PASS for the superseded SQLite-artifact proposal does not validate the revised PR head. Fresh checks for `aede3d73f81cb7c4a002e80530d14c618205b489` are required.

**Still unknown:** whether the production environment actually has the expected DSN, whether the SQLite-to-PostgreSQL migration completed on the live host, whether any legacy rows remain unreconciled, and whether the central Admin PostgreSQL backup is independently copied off-host and recoverable. No production host, database, credentials or backup was accessed; live migration verification and RPO/RTO remain NOT RUN / NOT MEASURED.


## Revised Admin PostgreSQL recovery contract — exact-head CI evidence — 2026-12-20

- PR #369 revised head: `c6507fe20b0814c6cd728749651dcac5175572ed`.
- [ARCH-02 SSH pins and restore rehearsal run 50649517773](https://github.com/vyborovamaria3-maker/claude-project/actions/runs/50649517773) completed **SUCCESS** on that exact head. All three jobs passed: port-aware SSH pin negative regressions; synthetic PostgreSQL 16/17 role-isolation and backup restore; synthetic PG16/PG17 + SQLite WAL full backup/restore and corruption rejection. The revised Admin contract checks seven required table-data entries, 18 critical columns and representative restored rows in alerts, analysis overrides and revoked sessions.
- Also completed SUCCESS at collection time: Repository hygiene, TG Collector security, Intelligence CI, Blockchain Settings V2, TG Collector frontend quality, Social campaigns/blockchain evidence, Mobile Responsive CI and Frontend Quality CI.
- Security Gates, Full Backtest Audit and POTAPoff predeploy gate were still **IN PROGRESS** at collection time. Security Lock Refresh was **SKIPPED**.
- This is synthetic CI only. No production database, live host, SSH connection, credential or backup was accessed. It does not prove live migration completion, off-host encryption/replication, independent operator restore, retention or measured RPO/RTO.

The earlier CI record for the superseded unconditional Admin SQLite-artifact proposal must not be used as evidence for this revised contract. PR #369 remains open and not deployed.
