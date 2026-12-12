# POTAPoff Intelligence 4.0 — implementation tracker

Status: draft foundation tranche, not release approval.
Base: PR #242 security branch, initial SHA ea89bd4f5ead0402b9a13e1749e970053dfdcbc7.
Implementation: PR #243; branch intelligence/v4-foundation.

The owner requested comprehensive modernization. The changes below are deliberately bounded; no claim is made that the entire roadmap is implemented. Existing source databases, outbox contracts, trading runtime and applied migrations remain intact. No manual CI dispatch, merge, live deployment or trading.

## Implemented code changes (acceptance pending)

| Commit | Scope |
|---|---|
| 0c5c57f | Exact case-sensitive 32-byte Solana address matching; cache v4 namespace; isolate ticker candidates from exact-address metrics; reject mismatched provider metadata; graph context matching |
| 666e6ee | Nullable manual snapshots and deltas; explicit missing provider failure; UI and API distinguish unknown from zero |
| cf48f0d | Additive features-v4 nullable contract and scoped zero checks; entry research gate for missing price/liquidity/on-chain observations; remove AI agreement bonus |
| ab54dd1 | Domain risk read model, legacy risk proxy label; manifest inventory (129 declared core features, 144 display labels, 11 reviewed partial UI dependencies) |
| 5eb8a7a | AQS v2 robust median-based proxies and usable sample coverage; no organic follower estimate; no network organic complement; null coordination when no pairs examined |

Local checks: six isolated assertion groups passed against two source files whose Git blob SHAs were matched (solana-address.ts, snapshot-state.ts); pure inventory function checked against the repository manifest (144 labels, 11 mapped dependencies, exact FOMO alias). These are not full workspace tests. The regression suites added/updated in the PR, production DB operations, provider integration, and new feature/risk/AQS code still require execution in an appropriate environment.

## Status by roadmap area

| Stage | Area | Status / next acceptance |
|---|---|---|
| 0 | Security release | External owner actions, exact-head CI, release checks remain open in #242 |
| 1 | Token identity | Address and attribution defects patched; actual mint-account attestation for standalone service still requires integration with existing proof contract |
| 2 | Data quality | Manual readings, jobs and a new feature schema improved; full source completeness/freshness/invalidation not implemented |
| 3 | Feature store | Additive v4 contract and partial dependency inventory; producer/consumer rollout, full mapping and validation pending |
| 4 | X | Exact-address filtering and graph interpretation improved; dynamic baseline and stable numeric author identity migration pending |
| 5 | Telegram | Existing pipeline retained; source reputation/cohort changes pending |
| 6 | KOL / audience | AQS v2 implemented; KOL matched outcomes, stable IDs and calibration pending |
| 7 | Blockchain | Existing evidence and forensics preserved; capital flow/pool continuity enhancements pending |
| 8 | Wallet / developer | Pending verified profiles and coverage analysis |
| 9 | Origin graph | Pending explicit repost/forward evidence families and point-in-time retractions |
| 10 | Narratives | Pending representative corpus, clustering, lifecycle validation |
| 11 | Campaigns / coordination | Macro-network false organic estimate removed; cross-token evidence graph and independent validation pending |
| 12 | Token lifecycle | Pending |
| 13 | Market regime | Pending |
| 14 | FOMO | Alias inventoried; formula/UI consolidation and validation pending |
| 15 | AI | Agreement bonus removed from entry; representative sampling, batch classification, evaluation pending |
| 16 | Cross-source fusion | Pending evidence family integration and validation |
| 17 | Risk | Additive domain proxy read model; structural checks and integration with product risk/alert gates pending |
| 18 | Entry / execution | Missing-observation gate and research label implemented; complete hard gates, execution integration and shadow validation pending |
| 19 | Backtesting | Pending common dataset/outcome contracts and economic validation |
| 20 | Discovery / ranking | Pending |
| 21 | Dashboard | Targeted truthful display changes; full UI integration pending |
| 22 | Performance / observability | Pending baseline measurement and profiling |
| 23 | End-to-end acceptance | Not run |

## Compatibility and limitations

- Exact address literals are observations, not independent on-chain mint attestation or full history.
- Existing persisted v1–v3 feature definitions and legacy cross-platform score formulas are unchanged. Features-v4 is additive; no automatic producer migration or live backfill.
- Feature inventory is a partial UI-level DAG. Unreviewed dependencies are not asserted independent. Run `node intelligence/scripts/feature-inventory.mjs` from a checkout.
- Manual counts are not necessarily comparable collection windows; they must not be described as global activity. Unknown count is null.
- Risk-domain read model exposes proxy inputs, not a structural safety assessment. Existing legacy risk score remains available for compatibility and must not be interpreted as a probability.
- AQS v2 and network API fields previously estimating organic followers/organic activity now return null; clients must support nullable values. AQS requires at least eight usable posts and at least 50% metric availability; thresholds are heuristic, not validated.
- Entry gating only limits positive conclusions when required observational inputs are missing; it is not a complete structural, executable or statistically validated trading gate. No authorization to execute orders is implied.
- Local coverage is intentionally limited; do not promote to production until full compile, database and integration checks, exact-head CI and review are complete.

## Next acceptance actions (not executed)

Run the standalone package network regression, Node Intelligence tests (including feature versions/inventory and cross-platform domains), Launcher typecheck and analysis tests on the exact reviewed SHA in isolated fixtures. Reconcile API consumers with nullable fields and check previous versions remain readable. Verify source provider attestation, full data completeness, and actual producer/consumer contracts before activating features-v4. Keep all research scores explicitly unvalidated until independent point-in-time tests.

The remaining roadmap should continue in small stacked PRs, with proof-backed source contracts, regression tests and explicit operator gates. Do not replace existing services with duplicating implementations.
