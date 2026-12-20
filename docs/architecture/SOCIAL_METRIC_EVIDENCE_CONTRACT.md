# Social metric evidence contract

Status: additive implementation in PR #367; Telegram channel/day copy-ratio and X author/day scam-ratio producers plus typed Telegram author bot-score transport and Intelligence consumer path are implemented but remain opt-in and are not deployed. Bot-score calculation and accuracy are not verified.

Related: #364, #174.

## Why a separate contract is required

The current Timeline event payloads emitted by the X and Telegram outbox builders are empty objects. The cross-platform daily snapshot query nevertheless reads `copypasta_ratio`, `scam_ratio`, and `bot_ratio` from individual Timeline event payloads.

There are existing upstream metrics, but their scopes differ:

- Telegram's `refreshTokenChannelMetrics()` in `tg-collector/src/analytics/token-intelligence.ts` computes `tg_channel_metrics_daily.copypasta_ratio` at **channel/day** scope. It is not a token-message score.
- `tg_author_bot_scores` is declared in `tg-collector/sql/011_token_intelligence.sql`; a repository-wide search did not find a producer write. A typed outbox adapter now exports an already-computed row if a reviewed caller invokes it in the same source transaction, but there is still no verified score writer or calibrated accuracy. Table existence is not evidence of populated scores.
- The inspected X Timeline outbox builder does not include a bot ratio. Any account-level bot-risk data must be traced to its actual producer and denominator before it is considered usable.
- X has an existing deterministic `scan_tweet_toxicity()` heuristic that writes `tweet_toxicity.scam_score` (`heuristic-v1`). This is a rule score, not a calibrated classifier probability. The new X producer defines `scam_ratio` explicitly as the fraction of scored posts with `scam_score >= 0.5`, aggregated by stable numeric author ID and UTC day. It is emitted at `author_window` scope with `coverageStatus: unknown`; no handle or tweet text is exported.

A channel/day or account-level score must never be copied onto every token-linked message. Doing so falsely turns a source-wide metric into token-level evidence and biases token averages.

## Contract shape

Use a separate, versioned `social_metric_observation` record/event rather than adding arbitrary numeric keys to Timeline payload JSON.

Required fields:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Literal contract version, initially `social-metric-v1`. |
| `observationId` | Stable idempotency key for this immutable observation revision. |
| `sourceSystem` | `tg` or `x`. |
| `metric` | Closed enum: `copypasta_ratio`, `scam_ratio`, `bot_ratio`. |
| `scope` | One of `channel_day`, `author_window`, `author_lifetime`, `token_day`, `message`. |
| `subjectRef` | Stable canonical reference for the scope subject; never a mutable handle. |
| `windowStart`, `windowEnd` | UTC half-open measurement window `[start,end)`; required for aggregate scopes. |
| `numerator`, `denominator` | Nonnegative integer counts when the metric is a rate. A zero denominator is represented as `value: null`, never as a zero ratio. |
| `value` | Finite ratio in [0,1], derived as numerator/denominator and checked against it. |
| `modelId`, `modelVersion` | Required for model-derived metrics; deterministic rule version for rule-derived metrics. |
| `observedAt` | When the source system had this result available. |
| `computedAt` | When the producer computed the observation. |
| `coverageStatus` | `complete`, `partial`, or `unknown` for the declared subject/window. |
| `evidenceCount` | Number of eligible source records considered. |
| `supersedesObservationId` | Optional pointer when a recomputation replaces an earlier observation. |
| `evidenceRef` | Opaque source evidence reference; no raw post/message body. |

For message-level classifier outputs, numerator/denominator may be omitted only if the model contract defines a calibrated probability rather than a population ratio. The schema must distinguish these meanings; do not mix probabilities and empirical ratios under the same metric key.

## Scope rules

1. `channel_day`: may describe a Telegram channel's full-day copy pattern. It may be used in a channel-quality view, but **must not** be attributed to every token mentioned by that channel.
2. `author_window`: describes an author/account over a stated period. `author_lifetime`: describes the cumulative author profile available at `observedAt` (for example X `author_reputation` built by `rebuild_author_reputation()`). Neither is proof of automation or human identity, and neither may be treated as token-specific.
3. `token_day`: allowed only when the producer computes the numerator and denominator from an explicitly token-attributed eligible population, with the attribution rule and independent-copy handling versioned.
4. `message`: allowed only when the classifier actually scores that message revision. A message score may be attached to that message's token evidence only when the message-to-token link is independently verified and the metric definition is valid at message scope.

Aggregation code must match exact metric + scope + subject + window. It must not silently promote channel or author observations to token scope.

## Metric definitions and provenance

- **Copypasta ratio**: current TG implementation is channel/day: `1 - unique_copy_clusters / clustered_messages` for messages assigned to an exact-normalized copy cluster. Its denominator excludes unclustered messages. This denominator must be preserved and displayed; do not relabel it as a percentage of all channel messages.
- **Scam ratio**: X author/day ratio = count of scored tweets with `tweet_toxicity.scam_score >= 0.5` divided by all tweets scored that UTC day for the same stable numeric author ID. Provenance is `heuristic-v1:scam-score-threshold-0.5`; this is a deterministic rule-threshold rate, not a calibrated probability or proof that an author is a scammer. Coverage remains `unknown` because the collector cannot prove that every post in the window was observed. No trustworthy TG scam producer was verified.
- **Bot ratio**: X has a separate `solana-launcher` scraping heuristic (`scoreAccountSuspicion`) that combines account-level engagement ratios, repeated promotional language, subscription promotion patterns, and tweet-text patterns. It is currently persisted by mutable handle in a local SQLite analysis database, uses a scrape-specific observed population, and has no stable author-ID join or calibration evidence in the inspected path. It is therefore not a valid source for the X Collector's canonical author/day observation yet. The X Collector's `author_behavior` table is also keyed by handle and contains behavioral features, not a validated bot classifier. Telegram's `tg_author_bot_scores` table is present in migration `011_token_intelligence.sql`, but repository search did not find a producer write. Do not emit `bot_ratio` until a producer, stable identity, eligible population, scope, model/rule version, and calibration/validation evidence are established.

Missing observations remain NULL. A zero value is valid only when a producer has established complete coverage and the denominator/metric definition makes zero meaningful.

## Privacy and integrity

- Never include raw Telegram or X message text, session data, API keys, cookies, or credentials.
- Use stable canonical references, not mutable usernames/handles.
- Hashes and opaque evidence references are identifiers, not a substitute for access control.
- Enforce finite values, ratio bounds, nonnegative counts, positive denominator, valid UTC windows, and `observedAt >= windowEnd` for a completed aggregate.
- Preserve immutable revisions. Corrections/retractions must be explicit and must not rewrite historical as-of knowledge silently.
- Keep producer opt-in independent from consumer deployment; no automatic production enablement.

## Required implementation sequence

1. Trace and test the authoritative producer for each metric; document whether it is a rate, probability, or score.
2. Add a shared typed schema and validation tests.
3. Telegram channel/day copy-ratio observations emit a separate `social_metric_observed` source outbox event in the same transaction as the daily aggregate refresh. X author/day scam-ratio observations emit after the existing toxicity scorer in a source outbox transaction. Both are opt-in, revision-specific, and contain no message text.
4. The Intelligence delivery path validates and persists this event into the append-only destination table; identical replay is idempotent and conflicting ID reuse fails closed.
5. `getSocialMetricObservationAsOf()` now selects the latest observation known by the requested cutoff, matching exact source, metric, scope, subject and window. It filters both `observed_at` and durable `created_at` to prevent future-knowledge leakage.
6. Update Cross-Platform scoring to consume only explicitly supported scopes. Keep channel/author metrics in their own views until token attribution is defensible.
7. Add diagnostics by source, metric, scope, day, and NULL reason without exposing source content.
8. Reconcile delivery/replay/ACK behavior with #174 and document rollout/rollback.

## Acceptance tests

- A channel/day copy ratio cannot appear as a token-level ratio for any token mentioned in that channel.
- An author-window bot score cannot be joined to a token unless an explicit, documented token attribution exists.
- Missing scam/bot producer evidence remains NULL, not zero.
- Numerator/denominator mismatch and out-of-range ratios are rejected.
- A late-arriving correction is invisible before its `observedAt` and visible after it.
- Replays are idempotent; superseded observations remain auditable.
- No raw social content or secrets appear in outbox payloads.
- Complete coverage with zero eligible events is distinguishable from unknown/partial coverage.


## Implementation status

The Intelligence package contains the typed validator, transactional persistence function, and exact-scope point-in-time reader `getSocialMetricObservationAsOf()` in `src/social-metric-evidence.ts`, plus migration `022_social_metric_observations.sql`. The reader filters on both `observed_at` and `created_at` and requires exact source/metric/scope/subject/window matches. The delivery layer has a dedicated `social_metric_observed` route; it does not create a fake registry entity or Timeline event.

Telegram's `refreshTokenChannelMetrics()` emits `copypasta_ratio` at `channel_day` scope into its existing source outbox, in the same source transaction as the aggregate refresh. X's NLP scheduler emits `scam_ratio` at `author_window` scope from `tweet_toxicity`, with numerator = scored posts whose heuristic `scam_score >= 0.5` and denominator = all scored posts for that author/day. Both carry exact numerator/denominator, UTC window, algorithm version, opaque evidence reference, and `coverageStatus: unknown`. Coverage is intentionally unknown because collected posts are not proof of complete source history. Both producers remain gated by their source-specific `*_INTELLIGENCE_OUTBOX_ENABLED` flags and are not enabled in production.

Corrections are new observations linked by `supersedes_observation_id`; source revisions are idempotent, and destination persistence rejects ID/content collisions. Unit tests cover the typed producer and destination delivery. The migration has not been applied to a live database. X bot-ratio producer and Cross-Platform scope-aware consumption remain outstanding. The existing X suspicion heuristic and TG bot-score table were inspected; neither currently provides trustworthy, stable-ID evidence for ingestion. The X scam ratio is an explicit heuristic threshold rate, not a calibrated scam probability; consumers must not treat it as such.


## Telegram author bot-score transport

A typed source adapter, `buildTgAuthorBotScoreOutboxEvent()` /
`emitTgAuthorBotScoreOutbox()`, transports an already-computed TG score as
`metric=bot_ratio`, `scope=author_lifetime`, `valueKind=probability`.
It requires a stable numeric Telegram author ID and carries no handles,
features JSON, raw message text, or credentials. The model registry identity
`tg-author-bot-score` is deliberately `shadow`; observation
`coverageStatus` is `unknown`. This is not a verified bot classifier, a
claim that an author is a bot, or token-level evidence. The source score table
has no verified writer, so transport is not yet a live producer.

X bot scoring remains unavailable. The graph export's zero is a placeholder;
handle-based behavior heuristics cannot be promoted to stable numeric author
scores. X bot availability therefore remains `producer_not_verified`.

## Availability diagnostic

The bounded destination-only diagnostic is available as:

`cd intelligence && INTELLIGENCE_DATABASE_URL=... npm run social-metrics:availability -- --from 2026-10-22 --to 2026-10-24 --as-of 2026-10-25T00:00:00Z`

It reports one aggregate row per UTC day for the expected producer contracts (TG channel/day copypasta, X author/day scam (producer unverified), X author/day bot (producer unverified)). It applies both `observed_at <= asOf` and `created_at <= asOf`, and returns observation/coverage/evidence/denominator counts plus a bounded null reason. It never returns subject references, handles, message IDs, evidence references, text, or credentials. TG bot, X scam, and X bot rows are explicitly `producer_not_verified` when no observation exists. The repository currently has no verified scoring writer for TG author bot scores and no stable-author-ID producer for either X metric; existing legacy handle-based scores are not silently promoted. This is a repository-audit status, not a measured zero risk/bot rate. The report is limited to 91 calendar days and reads only the Intelligence destination database.

Null reasons are distinct:
- `no_observation`: a verified producer contract has no observation known by the cutoff.
- `producer_not_verified`: no trustworthy bot-ratio producer has been verified.
- `partial_coverage` / `unknown_coverage`: observations exist but cannot establish complete coverage.
- `zero_eligible_evidence`: complete coverage exists but the denominator is zero; the metric value remains NULL.
