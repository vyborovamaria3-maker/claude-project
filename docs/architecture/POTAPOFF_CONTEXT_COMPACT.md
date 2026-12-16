# POTAPoff / Claude Project — compact handoff

**Updated:** 2026-12-14  
**Repository:** `vyborovamaria3-maker/claude-project`  
**Purpose:** compact continuation context for a new chat or agent. This is a working map, not a substitute for checking the live repository, PRs, source files, and automatic checks.

## 1. Rules for continuing

1. Work directly in the connected GitHub repository; the user previously chose not to upload another ZIP.
2. Before editing, read the live PR, branch HEAD, base SHA, changed files, and current diff. Never overwrite newer commits or force-push.
3. **Do not manually trigger CI.** Ordinary pushes may start normal automatic GitHub Actions; inspect those results and report them accurately.
4. Do not merge, deploy, migrate production databases, alter production data, place trades, or change live runtime without explicit user authorization.
5. Keep changes scoped, read-only where possible, reuse existing modules/contracts, and add regression tests.
6. Preserve independent source systems and evidence provenance. Unknown, missing, stale, partial, or truncated data must not silently become zero, neutral, complete, or safe.
7. Distinguish facts confirmed by source/tests from assumptions and proposals.

## 2. Analytics integration snapshot

Draft #277 (`integration/analytics-audit-276`) builds on #276 (`intelligence/rating-monitor`, snapshot `9f6ca071`). Review the diff relative to that parent. The dependency chain is still open for review. This work did not change main or deploy anything.

- The parent stack includes #242–252, #256–258, #260–261, #263–266 and #270–276. See #261 for reconciliation of #255 and #259.
- #277 incorporates the native SOL flow graph from #253 and turnover analysis from #254, including their tests. The workflow path-filter edit from #253 is excluded. Keep existing CI when reviewing the graph and verify graph-only trigger coverage separately.
- #262 contributes wallet source provenance. Three-hop sources participate alongside direct, relay and longer routes. Helius metadata lookup is opt-in. Default and test paths stay offline.
- #267 and #269 overlap on partial view data. Keep paired evidence, zero versus missing observations and nullable AQS from the parent stack alongside the KOL and identity features from #269 (snapshot `b506c6a9`). #268 was closed. Keep the newer dependency pins and container safeguards from #276.
- History checks distinguish reviewed synthetic CI service lines and scanner fixtures by commit, file and line digest. Current-tree and PR-diff scans still apply. Check the Actions run for the current head before making any release decision.

## 3. Project architecture to preserve

This is a monorepo, not one unified runtime/database:

- X Collector — independent PostgreSQL and ingestion.
- Telegram Collector — independent PostgreSQL and ingestion.
- Blockchain / Solana forensic module — SQLite and verified wallet projections.
- Node Intelligence — separate PostgreSQL, ETL/inbox, evidence and token intelligence.
- Standalone `memecoin-intelligence` service — separate application/storage/runtime.
- Python NLP/document processing — separate runtime.
- Shared contracts, event outbox, and AI gateway connect systems where explicitly supported.

Keep source ownership, database boundaries, temporal evidence, decoder/revision versions, and read-only/runtime boundaries explicit. Do not build parallel engines or silently treat copies/reposts as independent confirmations.

## 4. User-critical analytics and metrics

- Preserve the **real-subscriber-quality / audience-quality metric** the user explicitly asked to restore. Do not delete it or silently remove it from reports.
- Preserve AQS and its visibility. Its existing `pointEstimate = followers × AQS / 100` and `organicRange` are heuristic proxies, not a calibrated count of real people or a probability. Present uncertainty/sample size/coverage honestly; do not describe the proxy as a measured number of real/organic subscribers.
- Do not change production scores, weights, AQS, trading logic, or entry decisions as a side effect of wallet-research changes.
- Earlier channel-author ranking work used profitability 35%, loss risk 20%, liquidity 15%, discovery speed 15%, audience quality 15%; verify the live source before relying on those historical values.
- Do not add more composite scores until existing features, dependencies, and double counting have been audited.

Known standalone `memecoin-intelligence` correctness backlog from the earlier audit: case-sensitive mint identity/cache; do not mix ticker-only matches with exact mint identity; strict decoded address validation rather than regex-only validation; reject provider-returned mint mismatches; distinguish missing snapshot from observed zero; do not report `no_key` as completed. These findings were not proven fixed by the wallet PRs.

## 5. Wallet research work already present in the stacked PRs

Existing wallet analysis includes early-buyer cohorts, repeat-buyer comparison, transfer graphs, common senders, two-/three-address cycles, early-buy timing, same-slot groups, rapid buy/sell patterns, and chain-full launch anchoring where verified evidence is available.

### PR #257 — cross-launch funding

Compares current launch funding with up to 20 prior launches of the same unambiguous creator. It identifies recurring direct funders, two-hop relay roots, and addresses funding the creator before multiple launches. It keeps historical cohort completeness, transfer-history availability, projection coverage, and truncation separate.

### PR #258 — multi-hop funding

Adds bounded, time-ordered routes of 4–6 SOL transfers: external root → early buyer → intermediary early buyers → final early buyer. Intermediaries must relay after their own first buy and before the next recipient's first buy; repeated wallets in one route are excluded. Limits: 10,000 routes and 100,000 expansions per launch. HTML/terminal/JSON expose route examples and truncation.

### PR #260 — cross-developer funding (new work in this chat)

Adds read-only comparison across distinct, unambiguous creators:

- 30-day lookback; at most 50 other launches total and at most 3 launches per creator, preventing a prolific creator from dominating the sample.
- Requires a complete five-minute early-buyer window.
- Rejects conflicting creator claims in `dev_tokens` and `dev_forensics_analyses`.
- Uses legacy trade tables or current revision/decoder-verified forensic trade projections; tracks up to 100 early buyers per launch and reads current verified SOL-transfer projections.
- Groups shared roots across creators for direct early-buyer funding, two-hop relays, 4–6-hop routes, and pre-launch creator funding.
- Separates roots involving the current creator from overlaps found only among other creators; reports creator-pair overlaps.
- Exposes launch-list truncation, unavailable funding history, and projection coverage in JSON, HTML, and terminal output.

Primary files:
- `intelligence/src/wallet-research.ts`
- `intelligence/scripts/wallet-evidence.mjs`
- `intelligence/scripts/wallet-html.mjs`
- `intelligence/scripts/wallet-report.mjs`
- `intelligence/tests/wallet-research.test.mjs`
- `intelligence/WALLET_RESEARCH_RU.md`
- `docs/architecture/INTELLIGENCE_V4_IMPLEMENTATION_TRACKER.md`

Tests added for cross-launch direct/two-hop recurrence, multi-hop routes, shared sources across distinct creators, exclusion of same-creator launches, conflicting creator claims, and balanced per-creator sampling. Verify latest automatic CI before claiming these tests pass.

### PR #262 — wallet source identity and provenance

Adds read-only labels for funding-root addresses only: current external funders, recurring cross-launch roots, and cross-developer shared roots. It does not bulk-submit early buyers or intermediary wallets.

- Offline registry: `intelligence/data/solana-program-labels.json`, containing stable Solana program IDs sourced from official Solana docs. Exchange hot-wallet addresses are deliberately not hard-coded because they rotate.
- Optional Helius Wallet API batch identity: disabled by default; explicit CLI flag `--resolve-wallet-labels`; key from `HELIUS_WALLET_API_KEY` or `HELIUS_API_KEY`.
- One batch supports up to 100 addresses and costs 100 credits; identity access requires an eligible paid Helius plan. `--wallet-label-limit` caps the batch. No request occurs without explicit opt-in.
- Provider results are checked against the requested address set; duplicate/unrequested rows are rejected. Unlabeled, missing, skipped, and failed results remain distinct.
- HTML/terminal/JSON show centralized exchange, protocol/infrastructure, named entity, and risk-tagged labels, plus cross-developer shared-root counts with known service labels vs unclassified roots.
- Labels are external provider metadata, not on-chain proof of beneficial ownership or control. A CEX wallet can serve unrelated customers. Raw overlap counts remain visible; labels do not alter scores or trading logic.

Primary additional files:
- `intelligence/scripts/wallet-labels.mjs`
- `intelligence/data/solana-program-labels.json`
- `intelligence/tests/wallet-labels.test.mjs`

No provider lookup, cache write, SQLite write, migration, RPC call, AQS change, or real-subscriber-quality metric change occurs by default.

## 6. Evidence limitations — mandatory

A shared funding address can be an exchange, payment service, shared hot wallet, or other infrastructure. It does **not** prove common ownership, insider activity, coordination, manipulation, or causation. Two-hop and multi-hop routes are address/time topology, not proof that the same SOL moved through every edge. Do not add route-edge volumes together as traced capital.

A 100% wallet-projection figure applies only to the selected tracked wallets, not the full chain history. A capped sample is not the full population. Missing or incomplete evidence must not be presented as proof that no relationship exists. Report the exact scope and truncation.

## 7. Security and release constraints

PR #242 is the earlier repository-wide security remediation track. Historical secret findings have appeared in repository-history scans even when current-tree and PR-diff scans pass. Values must remain redacted. Provider credential revocation/rotation and historical review require the owner; do not claim those actions are complete. Keep security workflows enabled and do not bypass failing checks.

No wallet-research PR authorizes production deployment, database migration, trading, or main-branch changes.

## 8. Next actions

1. Compare draft #277 with the latest #276 and #269 heads. Review any changes since the snapshots above and verify the automatic checks for the exact integration commit.
2. Check KOL pages with zero and unknown views, sparse samples, partial valuation and missing AQS. Confirm that the CLI and HTML distinguish source labels from evidence of shared ownership.
3. Validate graph-only workflow coverage and review remaining pre-audit credential rotation with the owner. Keep raw secrets out of reports.
4. Before any future merge, review the full stack against main and agree on merge order. A clean diff against #276 alone cannot establish compatibility with main.
