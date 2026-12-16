# POTAPoff Intelligence 4.0 — implementation tracker

Status: draft foundation tranche, not release approval.
Base: PR #242 security branch, initial SHA ea89bd4f5ead0402b9a13e1749e970053dfdcbc7.
Implementation: PR #243; branch intelligence/v4-foundation.

The owner requested comprehensive modernization. The changes below are deliberately bounded; no claim is made that the entire roadmap is implemented. Existing source databases, outbox contracts, trading runtime and applied migrations remain intact. No manual CI dispatch, merge, live deployment or trading.

## Integration follow-up, 2026-12-14

Draft #277 on #276 includes the #253 native SOL graph and #254 turnover analytics alongside wallet labels from #262 and selected KOL changes from #269. The #253 workflow path filter is still separate. The #261 notes below describe that earlier snapshot. See [the handoff](POTAPOFF_CONTEXT_COMPACT.md) for review scope and remaining checks.

## Implemented code changes (acceptance pending)

| Commit | Scope |
|---|---|
| 0c5c57f | Exact case-sensitive 32-byte Solana address matching; cache v4 namespace; isolate ticker candidates from exact-address metrics; reject mismatched provider metadata; graph context matching |
| 666e6ee | Nullable manual snapshots and deltas; explicit missing provider failure; UI and API distinguish unknown from zero |
| cf48f0d | Additive features-v4 nullable contract and scoped zero checks; entry research gate for missing price/liquidity/on-chain observations; remove AI agreement bonus |
| ab54dd1 | Domain risk read model, legacy risk proxy label; manifest inventory (129 declared core features, 144 display labels, 11 reviewed partial UI dependencies) |
| 5eb8a7a | AQS v2 robust median-based proxies and usable sample coverage; no organic follower estimate; no network organic complement; null coordination when no pairs examined |

Local checks: six isolated assertion groups passed against two source files whose Git blob SHAs were matched (solana-address.ts, snapshot-state.ts); pure inventory function checked against the repository manifest (144 labels, 11 mapped dependencies, exact FOMO alias). These are not full workspace tests. The regression suites added/updated in the PR, production DB operations, provider integration, and new feature/risk/AQS code still require execution in an appropriate environment.

## Second implementation tranche — owner feedback and social intelligence

The owner explicitly requested that organic follower estimates remain part of the product. Preserve the analytical metric instead of deleting it; distinguish quality-weighted estimates from measured human-follower counts.

| Commit | Scope |
|---|---|
| 339d27e | AQS v3 restores organicFollowersEstimate and organicRange, retains robust median-based scoring, states that individual followers are not sampled, and invalidates prior cached results |
| 2616915 | X observed-activity baseline: seven prior equal-duration buckets, minimum four observed history buckets and five current tweets; median and MAD; opt-in only, no v1/v2 score change |
| bfc5fcb | X signals-report --observed-baseline option; Telegram current-state first-mention cohort report, outcome and risk coverage, missing-outcome bounds, read-only CLI |

Isolated verification on this tranche: Git blob hashes of the three modules copied into a temporary test directory matched GitHub exactly (AQS b4f2ba8f, X baseline 67fe28e3, TG cohort 5cc8276d). Local Node 22 type stripping executed 7 AQS, 4 baseline and 4 TG assertion groups successfully. Strict standalone TypeScript compilation of AQS and X baseline passed. TG query tests used a mock DB and the actual source version constants; PostgreSQL execution and full workspace tests have NOT run.

## Status by roadmap area

| Stage | Area | Status / next acceptance |
|---|---|---|
| 0 | Security release | External owner actions, exact-head CI, release checks remain open in #242 |
| 1 | Token identity | Address and attribution defects patched; actual mint-account attestation for standalone service still requires integration with existing proof contract |
| 2 | Data quality | Manual readings, jobs and a new feature schema improved; full source completeness/freshness/invalidation not implemented |
| 3 | Feature store | Additive v4 contract and partial dependency inventory; producer/consumer rollout, full mapping and validation pending |
| 4 | X | Exact-address filtering and graph interpretation improved; opt-in observed-window baseline and report added. Full coverage-aware cohort baseline, SQL execution and stable numeric author migration pending |
| 5 | Telegram | Read-only unique-token first-mention cohort report added; score integration, comparable market cohorts and DB acceptance pending |
| 6 | KOL / audience | AQS v3 restores organic follower estimate per owner feedback; actual follower-level sampling, KOL matched outcomes, stable IDs and calibration pending |
| 7 | Blockchain | Existing evidence and forensics preserved; capital flow/pool continuity enhancements pending |
| 8 | Wallet / developer | [Read-only wallet review](../../intelligence/WALLET_RESEARCH_RU.md) for stored creator claims, early fills, links and subsequent sales. Added same-slot groups, rapid round trips and rolling sell windows. Ownership and history completeness remain unknown |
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
| 20 | Discovery / ranking | [Descriptive source rankings](../../intelligence/SOURCE_RANKING_RU.md) from stored TG/X evidence. Calibration, forward validation and live adoption pending |
| 21 | Dashboard | Targeted truthful display changes; full UI integration pending |
| 22 | Performance / observability | Pending baseline measurement and profiling |
| 23 | End-to-end acceptance | Not run |

## Compatibility and limitations

- Exact address literals are observations, not independent on-chain mint attestation or full history.
- Existing persisted v1–v3 feature definitions and legacy cross-platform score formulas are unchanged. Features-v4 is additive; no automatic producer migration or live backfill.
- Feature inventory is a partial UI-level DAG. Unreviewed dependencies are not asserted independent. Run `node intelligence/scripts/feature-inventory.mjs` from a checkout.
- Manual counts are not necessarily comparable collection windows; they must not be described as global activity. Unknown count is null.
- Risk-domain read model exposes proxy inputs, not a structural safety assessment. Existing legacy risk score remains available for compatibility and must not be interpreted as a probability.
- AQS v3 preserves the organic follower estimate and range as quality-weighted heuristic scenarios, not measured human followers, probabilities or confidence intervals. It requires at least eight usable posts and at least 50% post metric availability, plus a positive integer follower count for estimates. Network-level organicScore remains null because absence of observed graph links does not measure organic activity. Actual follower-level sampling and empirical calibration are not implemented.
- X baseline compares only nonempty stored windows with known event and first-seen timestamps. Missing buckets are unknown, not observed zero. This is not an as-of historical training dataset or a market/age-normalized baseline, and does not alter signal weights or priority. CLI: `npm run signals:report -- --observed-baseline` in x-collector.
- TG cohort counts each token once per channel (earliest confirmed stored publication within the rolling 30-day window), before joining outcomes. The 24-hour outcome horizon is treated as mature after 25 hours. Missing matured outcomes remain in the denominator of the worst/best-case bounds. These are not confidence intervals, executable returns or a historical backtest. CLI: `npm run channels:research -- --source-id=<tg_sources.id>` in tg-collector; read-only. A nonexistent source ID is not distinguished from an empty stored cohort. Full history and mint attestation are not established by this report.
- Entry gating only limits positive conclusions when required observational inputs are missing; it is not a complete structural, executable or statistically validated trading gate. No authorization to execute orders is implied.
- Local coverage is intentionally limited; do not promote to production until full compile, database and integration checks, exact-head CI and review are complete.

## Next acceptance actions (not executed)

Run the standalone package network regression, Node Intelligence tests (including feature versions/inventory and cross-platform domains), Launcher typecheck and analysis tests on the exact reviewed SHA in isolated fixtures. Reconcile API consumers with nullable fields and check previous versions remain readable. Verify source provider attestation, full data completeness, and actual producer/consumer contracts before activating features-v4. Keep all research scores explicitly unvalidated until independent point-in-time tests.

Next high-priority work: connect existing explicit Telegram forward channel/message identifiers and verified X repost identifiers into evidence families; preserve unknown origin when the source metadata is missing. Extend channel research to matched market cohorts and integrate AQS into existing consumers without inventing follower-level evidence. The remaining roadmap should continue in small stacked PRs, with proof-backed source contracts, regression tests and explicit operator gates. Do not replace existing services with duplicating implementations.

## Author analytics follow-up

Reaction summaries expose observedEngagementPerView (null without qualifying posts) and engagementSampleCount. Pool only positive known views with complete nonnegative integer reaction counts. The legacy engagementPerView retains its zero fallback. All-post averages keep their original population. AQS exposes blockers and excludedPostCount. Missing counts already normalized to zero upstream cannot be recovered here. No follower sampling or calibration was added.

## Direct origin diagnostics (current state only)

- Telegram channel research adds forwardEvidence for the selected channel over 30 days. Count distinct (mint, source channel, source message) among confirmed token/post pairs. Report 24h outcomes for explicit forwards selected as first mentions. Unknown includes originals and incomplete metadata.
- In x-collector run `npm run archive -- origins --mint <address>`. The latest 1,000 matching archived posts are grouped by explicit retweeted/reposted target IDs only. Quotes and replies do not establish reposts. The original collector mapping omitted repost edges. See the HTTP follow-up below.
- Direct targets are not proof of independent authorship. Archive edges lack observation times. No historical replay, cross-channel ranking, cross-platform score changes or trading integration. PostgreSQL integration and query plans remain to be checked.

## Direct links and matched channel reports

X HTTP timeline, list and search pages now map explicit legacy repost targets by identical wrapper ID. Quoted posts, counts and DOM clues do not establish reposts. Archive references are retained across included duplicates and both reference field names. Existing rows are not backfilled. A parser that only supplies the original post ID cannot identify the wrapper. No collector or provider is activated by these changes.

From the repository root, with independent read access configured in each package, set SOURCE_ID and PEER_ID to different Telegram source IDs and MINT to the exact Solana address. Both optional arguments can be omitted for the original reports.

```sh
report=$(mktemp) || exit 1
trap 'rm -f "$report"' EXIT
npm --silent --prefix tg-collector run channels:research -- \
  --source-id="$SOURCE_ID" --compare-source-id="$PEER_ID" --x-mint="$MINT" > "$report" &&
npm --silent --prefix x-collector run archive -- origins --mint "$MINT" --telegram "$report"
```

- Comparison uses a repeatable-read snapshot and one first confirmed mention per mint per channel over 30 days. The 60-minute maximum separation is a research assumption. Same known forward pairs are excluded. Unknown origins remain labeled. Both 24h outcomes must be evaluated after 25h for the rate difference (primary minus peer, in fractions). Bounds allow incomplete mature pairs to favor either channel. This is a selected overlap, without liquidity matching or evidence of predictive skill.
- Telegram exports only visible status IDs in the citation block, grouped by message. The latest 1,000 confirmed matching messages in 30 days are compared with up to 1,000 latest matching archive posts regardless of age. Matching IDs can be posts or direct repost targets. Repeated links within a message count once per direct family. Target-only links do not establish that the target itself mentioned the mint. A citation is not an endorsement. The two databases are read separately. There is no historical replay, independent confirmation count, global ranking change or trading integration.

## Source rankings

The standalone Intelligence report uses the existing read-only connections, Solana ID validator and Launcher AQS. The market-only and full descriptive rankings are separate for Telegram and X. No production scoring, alerts, trading, backfills or migrations are changed. See the linked guide for sample gates and limitations. A successful test against disposable fixtures does not establish real coverage or predictive value.

## Observed buy concentration follow-up

The wallet report now includes HHI, effective buying-address count, top-1/top-10 buy shares, creator purchase share and deduplicated direct/narrow common-sender recipient shares, calculated over the full observed early-buy cohort before display limits. Broad common senders remain separate. The same block is rendered in terminal, offline HTML and JSON. Holder balances, supply concentration and capital concentration remain unknown. No change to AQS, risk scoring, source producers, migrations or execution.

Six isolated assertions against the concentration block fetched from GitHub (blob 3b156184c577397d925fd752f0f3e2ca6bcda622, TypeScript annotations removed for JS execution) passed. Three integration regression cases are added; native typecheck, full suite and CI have not been executed.


Clarification: only a prior launch whose early five-minute cohort itself exceeded the row limit is excluded from recurrence analysis. A limit hit while reading the later 24-hour exit window does not erase an already complete early cohort; it only limits the historical exit analysis.

## SOL transfer graph and recurrent funders

Added a bounded read-only graph to wallet research: incoming verified SOL transfers before tracked early buyers' first purchase, external-funder coverage, directed internal edges, and time-ordered two-/three-address cycles. Up to 100 buyers are selected by observed buy volume, plus an unambiguous creator; projection coverage and truncation are explicit. Conflicting mirrored transfer quantities are excluded. Shared-funder groups now show overlap with repeat early buyers and the historical launches represented. Cycle topology and edge volume are explicitly not interpreted as proof of same-capital return, common ownership, or manipulation. No trading or production scoring changes.

## Cross-launch funding intelligence

Added read-only comparison of verified pre-buy SOL funders across the current launch and up to 20 prior launches with the same unambiguous creator. Sender-address recurrence is matched independently of buyer-wallet overlap, so one source can be detected funding different buyer cohorts. The report also identifies time-ordered two-hop relay roots (external source → early-buyer intermediary → another early buyer) and recurring addresses funding the creator before multiple launches.

Each prior launch reads its early buyer cohort from legacy trade tables or, when absent/empty, from current revision/decoder-verified forensic trade projections. It tracks up to 100 buyers selected by observed buy volume and queries current revision/decoder-verified forensic transfer projections in the pre-buy lookback window. Historical funding reads are capped at 10,000 transfer rows per launch; an over-limit launch is excluded from funding recurrence while its complete early buyer cohort remains usable for repeat-buyer analysis.

The current launch graph also enumerates time-ordered 4–6 edge SOL routes from an external root through early-buyer intermediaries to a final early buyer. Each intermediary must relay only after its own first buy and before the next recipient's first buy; repeated wallets are excluded. Search is bounded to 10,000 routes and 100,000 expansions per launch, with explicit truncation coverage. Recurring roots are compared across launches even when all intermediary and recipient wallets change.

The report separates transfer-history availability, current wallet-projection coverage, and graph truncation. Partial coverage is never presented as proof that no recurring source exists. A 100% projection metric applies only to selected tracked wallets, not the complete chain history. Two-hop and multi-hop routes describe observed address/time topology, not tracing of the same capital. Recurring addresses do not prove common ownership, coordination, manipulation, or causation; observed transfer volumes are not additive traced capital. Prior launches whose full five-minute early-buyer window overlaps the next launch are excluded as incomplete cohorts. Relay-path and creator-funder candidate lists are bounded at 10,000 entries per launch; multi-hop search is bounded at 10,000 routes and 100,000 expansions. All truncation is surfaced rather than interpreted as absence of additional paths or sources.


## Cross-developer funding intelligence

Added a read-only cross-developer comparison on top of cross-launch and multi-hop funding analysis. It examines up to 50 launches from other unambiguous creators within a 30-day lookback (at most three launches per creator), requiring a complete five-minute early-buyer window and no conflicting creator claims in `dev_tokens` or `dev_forensics_analyses`. Same-creator launches are excluded from cross-developer counts. Up to 100 early buyers per launch are selected by observed buy volume; only current revision/decoder-verified SOL transfer projections are used.

Shared source roots are grouped across distinct creator addresses for direct early-buyer funding, two-hop relays, 4–6-edge routes, and SOL funding sent to creators before launch. The report separates shared roots across other creators from connections involving the current creator, and adds creator-pair overlap summaries. Launch-list, funding-history, projection and graph truncation are explicit. Common source addresses may be exchanges or infrastructure and do not prove common ownership, coordination, insider activity or manipulation. No AQS, real-subscriber-quality metric, production score, trading logic, migration or live runtime was changed.

Three-transfer SOL paths now have a separate quota and per-launch and recurrent-root summaries. Four-to-six-transfer totals retain their original scope. All three-to-six-transfer examples include the first qualifying transaction signature per edge. Prefix counts overlap across path lengths.

## Integration audit — PRs #242–260

- Base #260 includes #242–252 and #256–258. #259 and #260 branched from #258. This integration preserves both wallet reports, resolves the two documentation conflicts and includes three-transfer paths in cross-developer comparisons.
- #255 branched from #247. Audience freshness and dispersion diagnostics now keep the organic scenario fields from #244. Only usable observations can refresh the score. The Launcher keeps its existing AQS version and estimate contract.
- #253 and #254 target main independently. They remain outside this branch. The former changes the seed workflow, and the latter conflicts in the Launcher test command. Both heads reported failed security, backtest and predeploy checks. #242 showed action_required. The history scan failed on #243–260. Review these separately before release. No manual dispatch, production activation or merges.

### Same-creator Smart Money research signal

Offline wallet report only. Among early buyers excluding the creator, measure the token volume share attributable to qualifying wallets without observed funding links. Report evaluated volume separately. A null score means insufficient evidence, including missing current wallet projections. A zero requires at least one evaluated buyer. Shared senders including broad infrastructure are conservative exclusions and cannot establish ownership.

Reuse up to 20 previous launches with at least three observed non-creator early buyers and 24h elapsed before the current creation. Require priced buys strictly before sales, exact observed token closure and one trade source per window. At least three distinct qualifying samples per wallet, two thirds positive and positive aggregate gross SOL before fees. Open and missing outcomes are excluded, creating selection bias. Data may have gaps. This heuristic is uncalibrated and does not change live ranking or trading.



## Wallet source identity and provenance

Added a read-only, opt-in identity-enrichment layer for funding-root addresses only: current external funders, recurring cross-launch roots, and cross-developer shared roots. Early buyers and intermediary wallets are not bulk-submitted by default.

A small offline registry at `intelligence/data/solana-program-labels.json` contains only stable Solana program IDs published in official Solana documentation. Exchange hot-wallet addresses are deliberately not hard-coded because they can rotate and need current provider evidence.

External lookup is disabled by default. An explicit `--resolve-wallet-labels` CLI flag uses Helius Wallet API batch identity with `HELIUS_WALLET_API_KEY` (or an existing `HELIUS_API_KEY`). One request accepts up to 100 addresses and costs 100 credits; the identity endpoint requires an eligible paid Helius plan. `--wallet-label-limit` caps the selected lookup set at 1–100, so this path makes at most one request per report. API keys are sent in the `X-Api-Key` header and never emitted into reports or logs.

The output distinguishes centralized exchanges, protocol/infrastructure, named entities, risk-tagged addresses, provider-unlabeled responses, missing provider rows, skipped addresses, and provider errors. Provider labels carry source and retrieval timestamp. They are third-party identity metadata, not on-chain proof of beneficial ownership or control; an exchange root can serve many unrelated customers. No label is not evidence of safety or absence of a relationship.

Labels annotate the existing source graph only. They do not remove raw overlap counts or alter AQS, real-subscriber-quality, production scores, trading logic, migrations, databases, or live runtime. No external lookup is performed unless the user explicitly supplies the CLI flag and a provider key.

