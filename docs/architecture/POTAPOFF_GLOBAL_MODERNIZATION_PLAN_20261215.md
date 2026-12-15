# POTAPoff Global Modernization Plan

**Date:** 2026-12-15  
**Baseline:** `main` at `280f7e88041f02ef09f637453f62006182d3dbbe`  
**Status:** Proposal and implementation roadmap; no production code, database, deployment, or runtime setting is changed by this document.

## 1. Executive decision

Modernize POTAPoff around one evidence-first product workflow: **a user selects a verified Solana mint and receives a time-bounded, source-attributed intelligence dossier**.

Do not start by merging more analytics modules, consolidating databases, or introducing another broker. The repository already contains multiple independent applications, storage systems, source collectors, event outboxes, analytics implementations and many stacked draft PRs. The highest-value work is to make existing components interoperable, observable, secure and demonstrably useful.

The target product is a research and risk-analysis platform, not an automated trading system and not a claim of predictive profitability.

## 2. Verified baseline and constraints

The repository is a multi-runtime monorepo, not one deployable application or one shared database. The current architecture inventory distinguishes:
- Solana Launcher and its embedded blockchain evidence collector;
- independent X and Telegram collectors with their own storage and migration lifecycles;
- Node Intelligence and the separate Python document-intelligence runtime under the same top-level directory;
- Admin Control Center, Memecoin Intelligence, subscription service and Telegram Mini App as separate products/runtimes.

The source outboxes and destination inbox/timeline foundations exist, but opt-in code and CI fixtures do not prove live source delivery or a continuously supervised production consumer. Source token links must be verified; ticker, handle, free-text or arbitrary public-key matches must not be promoted into canonical token identity.

Preserve these invariants:
1. Independent source databases and migration histories remain independently owned.
2. Cross-database delivery is at-least-once with idempotent destination writes and ACK only after durable destination commit; do not claim distributed exactly-once semantics.
3. Keep `occurredAt`, `observedAt` and evaluation/as-of cutoffs distinct.
4. Preserve evidence provenance, revisions, deletion/retraction and explicit unknown/partial coverage.
5. No source producer or live integration is enabled merely because its code or tests exist.
6. No production database, external account, paid RPC, Telegram/X session or deployment is touched without a separate explicit operator-approved procedure.
7. Do not merge stacked PRs solely by age, title or apparent feature completeness; reconcile their base, dependency and changed-file overlap first.

## 3. Target logical architecture

```text
POTAPoff
├── Source systems (independent ownership)
│   ├── X Collector
│   ├── Telegram Collector
│   └── Solana evidence collector (currently inside Solana Launcher)
├── Evidence transport and contracts
│   ├── Versioned shared contracts and canonical IDs
│   ├── Source outboxes / destination inbox
│   ├── Idempotency, payload fingerprints and replay fencing
│   └── Provenance, revision and retraction
├── Intelligence core (Node Intelligence initially)
│   ├── Verified entity registry and token-link resolver
│   ├── Evidence timeline and coverage accounting
│   ├── Wallet / developer / social / market projections
│   ├── Feature and scoring registry
│   ├── Risk and anomaly analysis
│   └── Historical evaluation and calibration
├── Application boundary
│   ├── Authenticated, versioned read API
│   ├── Admin / operational control plane
│   └── Optional AI explanation gateway (read-only, evidence-cited)
└── Product experience
    ├── Token Intelligence dossier
    ├── Wallet and developer explorers
    ├── Evidence graph and chronology
    └── Monitoring, coverage and alerts
```

This is a logical target, not a mandate to move folders or merge runtimes immediately. Node and Python Intelligence must receive explicit distinct runtime names, commands, health checks, database ownership and deployment documentation before any structural rename.

## 4. Priority workstreams

### P0 — Make the existing platform safe and operable

#### P0.1 Security remediation
Use the source-level findings recorded in [CODE_REVIEW_20261215.md](../reviews/CODE_REVIEW_20261215.md) as a triage input, not as a verified exploit report or a completed fix. Reproduce each finding on the current main/PR head, assign a stable finding ID, add a focused regression test, fix in isolated PRs and obtain independent review.

First review candidates:
- AMP management-route authentication and safe localhost binding defaults;
- authentication rate limiting shared across workers and fail-closed behavior when Redis is unavailable;
- Telegram initData future timestamp bounds and callback throttling;
- TOTP replay prevention;
- admin task-worker recovery after completion persistence failure;
- Solana payment memo/reference binding, exact integer amount handling, transfer instruction parsing and checkout expiry;
- Telegram Mini App frontend/backend request contract compatibility;
- causal backtest purge/embargo at train/test boundaries.

Do not label any issue fixed until the regression test and latest-head CI pass. Re-check severity and exploitability against current code before changing labels.

#### P0.2 Repository governance and CI
Resolve [Issue #170](https://github.com/vyborovamaria3-maker/claude-project/issues/170):
- verify effective main rules/rulesets with repository admin;
- require relevant checks for code changes without making docs-only work permanently blocked;
- prove a failing check blocks merge;
- define review and emergency bypass ownership;
- protect against force-push and accidental direct updates.

The current connector could not establish the effective protection state in this planning pass; treat it as NOT VERIFIED until an administrator supplies evidence.

#### P0.3 Data protection and recovery
Resolve [Issue #172](https://github.com/vyborovamaria3-maker/claude-project/issues/172):
- inventory physical databases, logical schemas, volumes, owners and environments;
- separate production stores from local fixtures, Redis and temporary research stores;
- verify trusted SSH host fingerprints; never disable host-key checking to make backup work;
- perform a restore into an isolated destination;
- validate integrity and sample records;
- record measured RPO/RTO and recovery owner.

A successful backup job is not proof of recoverability. No live restore or destructive migration is part of this plan.

#### P0.4 Canonical verified-token evidence
Resolve [Issue #173](https://github.com/vyborovamaria3-maker/claude-project/issues/173):
- only accept a Solana mint after address decoding and mint-account verification appropriate to the source;
- retain native source identifiers and the verification method;
- represent unresolved, ambiguous and rejected candidates explicitly;
- attach revisioned token-link observations to exact evidence IDs;
- retract links when source evidence is edited/deleted or invalidated;
- reject stale replay that would resurrect a retracted link;
- fingerprint the complete event payload/entity set so a reused event key with changed content fails closed.

#### P0.5 Continuous delivery and supervision
Resolve [Issue #174](https://github.com/vyborovamaria3-maker/claude-project/issues/174):
- define an explicit operator-owned start/stop lifecycle;
- implement bounded polling, graceful drain/SIGTERM, lease fencing and restart recovery;
- ACK only after destination commit;
- provide bounded retry and operator-visible dead-letter handling;
- expose oldest pending event, delivery lag, last progress, retry count, DLQ count and source coverage;
- add disposable-database restart, duplicate, expired-lease, failed-ACK and destination-outage tests.

Keep source opt-in flags disabled until the acceptance evidence exists.

#### P0.6 Live verification
Resolve [Issue #175](https://github.com/vyborovamaria3-maker/claude-project/issues/175) separately from CI:
- operator-approved, read-only X observation;
- dedicated permitted Telegram test session and source;
- capped Solana RPC observation with finality/coverage recorded;
- sanitized evidence, exact SHA, timestamps, environment and expected/actual assertions.

Unrun live checks remain NOT RUN. Do not expose credentials, sessions, private keys or connection strings in GitHub.

### P1 — Deliver one coherent user workflow

#### P1.1 Reconcile the PR portfolio
There are many open draft PRs with overlapping wallet, social, creator, audience, turnover and scoring scope. Before merging:
- generate a current dependency graph of PR head/base branches;
- identify duplicate implementations and conflicting contracts;
- group PRs by domain and intended release;
- preserve useful work but select one canonical implementation per capability;
- rebase/retarget only after inspecting the actual diff;
- close or supersede abandoned duplicates with a clear rationale.

Do not merge the entire draft queue as a batch.

#### P1.2 Token Intelligence MVP
Deliver one end-to-end read-only journey:
1. Search/select a verified Solana mint.
2. View source-qualified evidence and chronology.
3. Inspect social, wallet, developer and market observations.
4. See coverage, freshness, missing sources and unresolved identities.
5. Open every material conclusion to its underlying evidence.
6. Distinguish observed facts, derived metrics, heuristics and hypotheses.

The first release should be narrow and reproducible. Do not require a graph database or a full platform rewrite; begin with the current PostgreSQL-backed registry/timeline and add graph projections only where query patterns justify them.

#### P1.3 Intelligence Graph
Build a typed, time-aware graph projection over existing canonical entities and evidence:
- nodes: verified mints, wallets, verified developer identities where available, X authors, Telegram sources and evidence records;
- edges: observed funding, verified transaction participation, source mention/link, repeated co-occurrence and other explicitly defined relations;
- every edge has source evidence, observed time, validity/retraction state and confidence/provenance;
- distinguish direct on-chain facts from inferred association;
- never imply common ownership solely from shared funding or temporal overlap.

Start with explainable SQL-backed graph queries and bounded neighbourhood views. Evaluate a dedicated graph store only after measuring query and scale limitations.

#### P1.4 Data quality and operational observability
Add per-source freshness, last successful progress, queue lag, missing identity counts, retraction counts, coverage windows, RPC/provider errors and backup age. Dashboards must expose partial coverage and stale data rather than silently presenting empty results as negative findings.

### P2 — Improve research quality after reliable data exists

#### P2.1 Scoring registry
Give every score a versioned definition, feature lineage, as-of cutoff, training/evaluation population, sample count, missing-data policy, uncertainty and calibration evidence. Keep Developer, Wallet Network, Social Influence, Audience Quality, Market Quality and Manipulation Risk as separate dimensions before considering any composite.

Avoid arbitrary weighted averages. Test incremental value, correlations and stability on temporally separated holdouts.

#### P2.2 Anomaly detection
Introduce anomaly candidates as reviewable hypotheses, not verdicts. Begin with interpretable baselines and robust statistics; add clustering, Isolation Forest or graph anomaly methods only where the feature population and labels support evaluation. Every alert must show why it fired, evidence coverage, false-positive caveats and a suppression/feedback path.

#### P2.3 Historical pattern and outcome engine
Freeze features at decision time, enforce purging/embargo for overlapping forward labels, preserve unavailable outcomes as NULL/insufficient-data, and evaluate multiple horizons. Report calibration, precision/recall where labels exist, uncertainty and baseline comparisons. Never infer profitability from retrospective pattern similarity alone.

#### P2.4 AI explanation gateway
AI may summarize already-authorized evidence and explain score components. It must not invent missing evidence, silently resolve ambiguous entities, write to source stores, or present speculative attribution as fact. Store model/prompt version and cited evidence IDs for reproducibility.

## 5. Explicit non-goals for this modernization

- No immediate database consolidation.
- No immediate microservice split or wholesale folder move.
- No new broker/queue while the current outbox/inbox path is not operationally proven.
- No automatic trading, wallet signing or transaction submission.
- No live X/Telegram actions or paid provider calls without operator approval.
- No claims of predictive alpha, profitability or verified ownership without independent evidence.
- No enabling opt-in producers or changing production flags as part of a documentation/architecture PR.

## 6. Milestones and acceptance criteria

| Milestone | Deliverable | Exit criteria |
|---|---|---|
| M0 — Baseline | Current architecture and PR dependency inventory | Exact main SHA, current PR graph, ownership/runtime map, all unknowns labelled |
| M1 — Safety | Security fixes, branch governance and recovery proof | Reproduced findings fixed with tests; effective branch rules; isolated restore evidence |
| M2 — Evidence pipeline | Verified token links and supervised delivery | Three-source replay/retraction tests pass; lag/DLQ metrics; bounded restart drill |
| M3 — MVP | Token Intelligence dossier | One verified mint journey works end-to-end with source evidence, coverage and freshness |
| M4 — Graph | Explainable relationship explorer | Typed edges, evidence drill-down, time bounds, retraction and no ownership overclaim |
| M5 — Research | Versioned scoring, anomaly and outcome evaluation | Frozen as-of features, holdout/embargo, uncertainty and reproducible reports |
| M6 — Pilot | Limited user pilot | Measured usefulness, reliability, latency and operating cost; explicit go/no-go |

Milestone dates should be set only after owners, test environments and dependencies are confirmed. Do not invent delivery dates from the repository snapshot.

## 7. First implementation sequence

1. Refresh the main SHA, open PR list, PR head/base dependencies and current checks.
2. Normalize the security review into a deduplicated finding register; reproduce the highest-risk findings first.
3. Create focused remediation PRs with regression tests; do not combine unrelated security fixes.
4. Close P0 operational gates with evidence, not documentation-only status changes.
5. Build the verified token-link and event fingerprint contract additively.
6. Prove supervised outbox delivery in disposable independent source/destination databases.
7. Deliver the narrow Token Intelligence dossier using existing storage and API foundations.
8. Add the graph and research capabilities incrementally after the MVP is measurable.

## 8. Required evidence format

Every implementation or operational claim must record:
- UTC timestamp and exact full commit SHA;
- branch/PR and changed components;
- command/workflow and runtime versions;
- test class: unit, integration, disposable DB, CI, live external or production;
- expected and actual results, exit code and sanitized log/check link;
- fixtures/environment identity without secrets;
- coverage limitations, owner and reviewer.

Use the status vocabulary consistently: `IMPLEMENTED`, `OFFLINE TESTED`, `CI PASSED`, `LIVE VERIFIED`, `NOT RUN`, `BLOCKED`. These statuses are not interchangeable.

## 9. Source documents

- [As-Is architecture](ARCHITECTURE_AS_IS_20261101.md)
- [Target architecture](ARCHITECTURE_TARGET_20261101.md)
- [Data contracts](DATA_CONTRACTS.md)
- [Known gaps](KNOWN_GAPS.md)
- [Live test register](LIVE_TESTS.md)
- [Platform readiness execution plan](DELIVERY_PLAN_20261024.md)
- [2026-12-15 source-level code review](../reviews/CODE_REVIEW_20261215.md)
- [P0 issues #170–#175](https://github.com/vyborovamaria3-maker/claude-project/issues?q=is%3Aissue+is%3Aopen+label%3AP0)

---

**Decision requested at review:** approve/revise this roadmap and nominate owners for M1–M3. This document does not authorize production changes or merge any existing PR.
