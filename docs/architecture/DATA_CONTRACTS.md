# ARCH-01 — X/TG/Blockchain → Intelligence data contracts

Verified against repository main at `8dc7c2943ef08978f55009b15c86cd451517b654` on 2026-10-20. This is an **inventory**, not a claim of live deployment or full historical coverage. Preserve independent collection databases and laptop-local X/TG/Blockchain workers.

## Ownership and boundaries

| Domain | Owner / storage | Canonical source records | Integration state |
| --- | --- | --- | --- |
| X | `x-collector` / independent PostgreSQL; authoritative migration manifest `lib/trade/migrations.ts` | tweets, authors, metric observations, `tweet_token_links`, `outbox_events` (migration 050) | Opt-in `X_INTELLIGENCE_OUTBOX_ENABLED=true`; default-off |
| TG | `tg-collector` / independent PostgreSQL; native numbered SQL ledger | `tg_messages`, `tg_sources`, `tg_message_links`, `tg_tokens`, `tg_token_candidates`, `outbox_events` (migration 015) | Opt-in `TG_INTELLIGENCE_OUTBOX_ENABLED=true`; default-off |
| Blockchain | `solana-launcher/data/trade.db` / SQLite with WAL-aware backup | `chain_seed_events` raw evidence, `token_trades` legacy authoritative analytics input, derived wallet caches, SQLite `outbox_events` | Opt-in `BLOCKCHAIN_INTELLIGENCE_OUTBOX_ENABLED=true`; default-off |
| Cross-source Intelligence (Node) | `intelligence/src` and `intelligence/migrations/001–003` / **separate** PostgreSQL | `intelligence_inbox`, `entity_registry`, `entity_evidence`, `timeline_events`, `timeline_event_entities`, `feature_versions`, `chain_token_features` | Bounded CLI `intelligence/scripts/run.mjs`; `INTELLIGENCE_ETL_ENABLED=true` needed for `--once`; **no supervised continuous worker verified** |
| POTAPoff Python Intelligence | **Also located under `intelligence/`**: `cli.py`, `bootstrap.py`, `storage/`, `scoring/`, `worker/` | Separate `intelligence_documents` and `intelligence_jobs` PostgreSQL schema, or dedicated SQLite backend | Different Python runtime with GitHub/web/RSS/YouTube providers; **not** the Node outbox ETL |
| POTAPoff backend/UI | `solana-launcher`: Next.js + separate Python backend and Alembic migrations | UI/API and existing trade evidence | X/TG/Blockchain Settings are separate controls, not a verified unified Token Intelligence API |
| Memecoin Intelligence | `memecoin-intelligence` / independent PostgreSQL + Redis | Own feature/graph and optional AI research | Not automatically part of Node Intelligence destination |
| Admin | `admin-site` / own SQLite operational state | `admin_audit`, `revoked_admin_sessions`, `feature_flags`, `alerts` | Admin/control domain; not a canonical token DB |
| Subscription / MiniApp / MCP | `solana-subscription-service`, `telegram-miniapp`, `mcp-servers` | Separate product state; MCP can read local trade DB | Keep out of token-evidence bus unless a specific use case is justified |

**Do not count these as one interchangeable PostgreSQL or one shared authentication domain.** No physical database/schema migration is authorized by this inventory.

## Identity (existing `packages/contracts/src/canonical-ids.ts`)

| Kind | Canonical format | Validation / caveat |
| --- | --- | --- |
| Solana token | `solana:<full-base58-mint>` | Address must decode to exactly 32 bytes; syntactic validity does **not** prove it is a token mint |
| Solana wallet | `solana:<full-base58-address>` | Same address format; must not confuse a token account with a verified owner |
| X author | `x:<stable-numeric-author-id>` | Never a mutable `@handle` |
| X source | `x:account:<stable-numeric-id>` | Account identity, not author promotion/ownership evidence |
| TG source | `tg:source:<stable-numeric-peer-id>` | Never `tg_sources.id` local surrogate or mutable username |
| Evidence | `x:tweet:<tweet_id>`; `tg:message:<peer_id>:<message_id>`; `chain:tx:solana:<64-byte-base58-signature>` | Provenance refers to source observation; identity and event revision are distinct |

**Adapter discrepancy:** Telegram `tg_tokens.chain_id` / candidates may use `solana-mainnet`, while shared `Chain` uses `solana`. A versioned adapter must explicitly map *verified* mainnet Solana records to the canonical chain. Reject unsupported networks and ambiguous IDs. Preserve native source strings for audit.

## The confirmed missing link

The existing **source** outbox emitters do not yet produce verified canonical `token` refs:

| Source emitter | What is actually emitted in the base event | Why it is not a token link |
| --- | --- | --- |
| `x-collector/src/collector/persistence/intelligence-outbox.ts` | `author` ref; `tweet_observed`, `tweet_published` timeline | Search-query mint and author handle cannot prove a tweet mentions that mint |
| `tg-collector/src/persistence/outbox.ts` | `source` ref; message revisions and separate soft-deletes | Text/ticker/candidate is not an on-chain-verified mint |
| `solana-launcher/scripts/blockchain-intelligence-outbox.cjs` | `wallet` ref; raw wallet observation | Raw transfer/provider response is not a verified swap, token mint or PnL |

The destination has a `queryTokenTimeline(...)` function, but it filters `timeline_event_entities.kind='token'`. Therefore **three successful source deliveries do not alone produce a populated token timeline**. Do not invent token refs from context or promote an arbitrary Solana public key.

Proposed next contract, after evidence review: a separate, *revisioned and retractable* **token-link observation** attached to the exact X/TG/chain evidence ID, with source parsing version, resolution status, validation method, observation time, canonical token ID only for verified links, and explicit retraction on edited/deleted evidence. Add a new event kind and additive migrations; do not retroactively mutate historical outbox event keys.

## Event/delivery invariants already implemented

1. Persist native source row and outbox revision event in **the same source DB transaction**.
2. Claim with lease, commit the claim, then write destination transaction.
3. Destination `intelligence_inbox`, registry/evidence and optional timeline commit before source ACK.
4. Duplicate `(source_system,event_kind,event_key)` is idempotent; expiry/failed ACK may legitimately cause **at-least-once** replay. No exactly-once cross-database transaction.
5. `occurredAt` and `observedAt` are distinct; as-of timeline queries require both cutoffs.
6. Writer emits sanitized provenance, not X cookies, TG session, proxy credentials, raw secret URLs, or unreviewed message bodies.
7. Rollout flags remain OFF until backups, verified migrations, a functioning target, and isolated failure/restart tests.

**Known residual:** collision detection compares event identity/schema/evidence source, but a duplicate key with a changed complete entity set/payload is not yet fully fingerprinted. Treat this as a blocker for mutable materialized links; see `KNOWN_GAPS.md`.

## Independent migration contracts

- X: the **explicitly ordered** `x-collector/lib/trade/migrations.ts` manifest, including repeated historical numeric prefixes and `050_intelligence_source_outbox.sql`; never sort just by prefix or rewrite applied files.
- TG: its own native SQL/checksum runner; `015_intelligence_outbox.sql` is followed by later independent migrations through `022_external_discovery.sql`.
- Blockchain: existing WAL-aware SQLite `trade.db`; source outbox table is additive in the opted-in local startup path.
- Node Intelligence: isolated destination PostgreSQL migration order `001_entity_registry.sql`, `002_timeline.sql`, `003_feature_store.sql`.
- Python Intelligence: **separate** storage schema in `intelligence/storage/postgres_schema.sql`; not a replacement for Node migrations.

## Verification and rollout gates

- Existing tests: `intelligence/tests/cross-db-delivery.test.mjs`, `isolated-source-delivery.test.mjs`, `delivery.test.mjs`, `timeline-postgres.test.mjs`; standalone adapters have PG/SQLite tests.
- ARCH-03 adds `cross-source-token-timeline.test.mjs`: three physically separate source stores (X/TG isolated PG schemas + SQLite) → destination PG, synthetic **preverified** token refs, as-of boundaries and replay idempotency. **It proves destination handling only; source token resolvers do not yet exist.**
- CI: `.github/workflows/intelligence-foundation.yml` uses disposable PostgreSQL 16 and Node 22 and sets `INTELLIGENCE_TEST_DB_URL`.
- No live credentials, no user database migrations, no X/TG login, no Solana RPC or external publication should be required by ARCH-01/03.
- Manual production activation only after backed-up/restore-tested native databases, applied migrations, runbook and explicit operator gate.

See `docs/architecture/CODEX_FINAL_INTEGRATION_PLAN_20261018.md` for earlier integration caveats and `docs/architecture/KNOWN_GAPS.md` for current release blockers.


## TG Collector sprint-0 implementation audit — 2026-10-22

Scope: source-code/SQL inventory on `main`; **not a query of the user's running databases**. Existing ARCH-01 canonical contracts above remain authoritative. Do not introduce a second physical `canonical_token_id` column without a measured need.

| TG object / contract | Verified native identity and evidence | Consumer / update mechanism | Explicit limitation |
| --- | --- | --- | --- |
| `tg_sources` | Source surrogate `id`; verified Telegram `peer_id` is the external identity. `current_username` may change. | MTProto channel engine and discovery. | Do not use usernames as stable cross-source IDs. |
| `tg_messages` | Primary evidence `(source_id,message_id)`, Telegram publication time vs local observation. | `src/engines/channel.ts`, `src/persistence/messages.ts`. | First observed is not first ever published. |
| `tg_message_links` | `(source_id,message_id,kind,target_kind,target_key)`; `analysis_version`, plus `extractor_name` added in migration 011. | Evidence extraction/backfill, graph rollups. | Links are observations, not proof of actor control. |
| `tg_graph_daily_edges` | `(source_id,day,kind,target_kind,target_key)` in migration 003. | Page writes / `analyze:backfill` / `analyze:refresh`. | Native field is **`kind`**, not `edge_kind`; graph is evidence aggregation. |
| `tg_tokens` | **`PRIMARY KEY(chain_id,mint)`**, migration 011; Solana native chain value `solana-mainnet`. | Explicit `tokens:resolve` verifies on-chain mint layout. | Map verified `solana-mainnet` → shared `solana:<mint>`; never infer a token from a syntactically valid address. |
| `tg_token_candidates`, `tg_ticker_registry` | Candidates may be unresolved; ticker registry has confirmed/probable/unresolved statuses. | Extractor and resolver/ticker reconciliation. | Ticker alone is not a canonical token. |
| `tg_token_mentions` | `(source_id,message_id,chain_id,mint,mention_type,analysis_version)`; observed evidence and orphan state. | Resolver and evidence lifecycle; versioned index `(chain_id,mint,message_date)`. | Query token mentions only with explicit status and coverage predicates. |
| `tg_token_first_mentions` | One row per `(chain_id,mint)`; source/message/time and `coverage_status`. | `refreshTokenFirstMentions`; also recomputed during token resolution. | Earliest **collected** eligible observation only. |
| `tg_message_fingerprints`, `tg_copy_clusters` | Per-message exact normalized SHA fingerprint, cluster ID, extractor version. | `syncMessageTokenCandidates`. | Deterministic copy matching; not proof of bots or broad semantic similarity. |
| `tg_token_velocity` | Windows `5m/15m/1h/6h/24h`; counts of mentions, sources, authors, independent clusters, velocity and acceleration. | `refreshTokenVelocity`, called by **manual** `analyze:refresh`. | `z_score` currently inserted as `NULL` by this function; no scheduler demonstrated in TG worker. |
| `tg_channel_scores` | Composite and component scores, model version, sample size and confidence bounds. | `refreshChannelScores` from manual refresh and some token resolution paths. | Composite is deliberately `NULL` without >=5 outcomes **and** remaining component inputs; no `score_reason` column verified. |
| `tg_token_market_snapshots`, `tg_token_outcomes` | Provider-timestamped snapshots and per-message token outcomes. `outcome_status`: pending/complete/insufficient_data/risk_confirmed. | Explicit `market:refresh` and `market:outcomes`. | No `result_reason` column verified; current snapshots are not historical pricing. |
| `tg_signals`, `tg_backtest_runs/results` | Versioned signals and historical evaluation records. | `analyze:refresh`, explicit `backtest:run`. | Offline code existence does not validate PnL or out-of-sample performance. |
| `outbox_events` | Source-event key `tg:<peer>:<message>:rev:<hash>`; source identity `tg:source:<peer>`. | `src/persistence/outbox.ts`; default-off `TG_INTELLIGENCE_OUTBOX_ENABLED`. | Ordinary message event contains **source** ref, not verified token ref; separate verified-token path needs end-to-end source/consumer proof. |
| `schema_migrations` | `name,checksum,applied_at,applied_by` in `src/db.ts`. | TG checksum-enforcing migration runner. | Checked in code, not replayed against live user DB in this audit. |

### Pipeline triggering: verified from entrypoints

- `npm run worker` → `src/runtime/worker-loop.ts`: MTProto connect → `discoverPublicSources` → queue `claim` → `processJob`; singleton advisory lock, heartbeat, FloodWait handling. **No periodic invocation of `analyze:refresh`, `market:refresh`, `market:outcomes`, `backtest:run` is present in this loop.**
- `npm run analyze:backfill`: offline evidence re-extraction and graph/day updates.
- `npm run analyze:refresh`: graph/source rollups, token first mentions, channel metrics, velocity, signals, narratives, channel scores. Do not run concurrent with worker unless concurrency has been explicitly reviewed.
- `npm run tokens:resolve`: explicit on-chain RPC mint validation; may incur provider usage/cost.
- `npm run market:refresh`, `market:outcomes`, `backtest:run`, `db:metrics`: separate CLI entrypoints, not demonstrated to be periodically scheduled by TG worker.
- Next.js `solana-launcher/app/api/integrations/tg-collector` is an interface into TG's own DB; this is **not** proof that Node Intelligence token timeline is populated.

Source references: [TG SQL 011](../../tg-collector/sql/011_token_intelligence.sql), [rollups SQL 003](../../tg-collector/sql/003_graph_rollups.sql), [TG migration runner](../../tg-collector/src/db.ts), [worker loop](../../tg-collector/src/runtime/worker-loop.ts), [analytics refresh](../../tg-collector/src/analytics/refresh.ts), [market analysis](../../tg-collector/src/analytics/market-data.ts), [TG outbox](../../tg-collector/src/persistence/outbox.ts), [shared IDs](../../packages/contracts/src/canonical-ids.ts). See [TG live test register](LIVE_TESTS.md) and [known gaps](KNOWN_GAPS.md).


## Cross-source identity and storage status — 2026-10-24 delta

The inventory above was written against `main` as of 2026-10-20 and partly extended in the TG documentation audit of 2026-10-22. On 2026-10-24, `main` was observed at `8f79ce9284e42e35de78e0e983c6ba460677ef58`. This delta does not supersede native schema documents or assert a production DB inspection.

- [PR #165](https://github.com/vyborovamaria3-maker/claude-project/pull/165) proposes `canonicalTokenIdFromNative` and X/TG/chain mint identity tests; **OPEN** against `main`, not yet a deployed production contract. Independent social evidence and retractable source revisions remain necessary.
- [PR #166](https://github.com/vyborovamaria3-maker/claude-project/pull/166) supplies an opt-in AI read model on top of the #165 feature branch; **OPEN**. [PR #167](https://github.com/vyborovamaria3-maker/claude-project/pull/167) separately targets main with overlapping analytics/AI gateway capabilities; **OPEN**. Reconcile authentication and schema ownership before shipping either design ([review issue #176](https://github.com/vyborovamaria3-maker/claude-project/issues/176)).
- The Node and Python Intelligence runtimes remain different deploy and data/permission boundaries. A runtime sharing the `intelligence/` directory does not imply common tables, migrations or privilege scope.
- This repository has multiple PostgreSQL, SQLite and Redis roles. **“9 databases” is unverified** until [#172](https://github.com/vyborovamaria3-maker/claude-project/issues/172) enumerates actual physical instances/owners/environment. Counting source schemas, product databases, CI fixtures and Redis as interchangeable DBs is incorrect.
- No source outbox opt-in, consumer supervision, production migration, private provider credential or live source identity can be inferred from this documentation change. Require [#173](https://github.com/vyborovamaria3-maker/claude-project/issues/173), [#174](https://github.com/vyborovamaria3-maker/claude-project/issues/174), [#175](https://github.com/vyborovamaria3-maker/claude-project/issues/175) and actual [LIVE_TESTS](LIVE_TESTS.md) evidence.

For planned boundary choices, see [ADR-0001](ARCHITECTURE_DECISIONS/0001-independent-evidence-and-runtime-boundaries.md). All changes remain proposal-level until accepted by maintainers.


## Native mint verification status — 2026-10-24 after #165 merge

[PR #165](https://github.com/vyborovamaria3-maker/claude-project/pull/165) was merged to `main` at `0bfd1c71c438d2f32a93652f4b6a2670c38d7b9b` (2026-10-24). Its tests and API use the versioned source-qualified `token_link_verified` / `token_links_invalidated` contract, native TG `solana-mainnet` → canonical `solana:<mint>`, and strict key-order-independent JSONB comparison. The merged [#184](https://github.com/vyborovamaria3-maker/claude-project/pull/184) adds an isolated X/TG PostgreSQL + blockchain SQLite → Intelligence PostgreSQL regression with commit-failure/no ACK and replay handling. This is **implemented and offline/CI tested**, not verified live.

A bounded opt-in X mint verification CLI **already exists** at [`x-collector/scripts/verify-x-token-links.ts`](../../x-collector/scripts/verify-x-token-links.ts). It uses a dedicated source-row-lock/recheck after a valid RPC mint-account proof, enforces three independent opt-ins, RPC budgets and a dry-run default; it does not run automatically with X collection. See [X_MINT_VERIFICATION](X_MINT_VERIFICATION.md). The TG resolver has an opt-in transactional verified source producer. Blockchain is a separate supported/unsupported provider-parsed revision record; neither a raw wallet observation nor a chain revision proves a settled trade or PnL.

Open [#166](https://github.com/vyborovamaria3-maker/claude-project/pull/166) and [#167](https://github.com/vyborovamaria3-maker/claude-project/pull/167) remain draft AI/read-model proposals: reconcile scopes before enabling provider calls or running new migrations. The physical production DB inventory remains unverified, and no real source collection, paid RPC, backup/restore or live cross-source emission was executed in this documentation work.


## Solana-only target decision — 2026-11-01

This addendum supersedes earlier references in this historical inventory that described EVM chains as supported product networks.

**Approved target scope: Solana only.** New canonical token IDs, verified token links, Blockchain evidence and cross-source token timelines must use `solana:<full-base58-mint>`. Do not add Ethereum, Base, Arbitrum, Bitcoin or other chain collectors/producers.

The canonical cross-source path has now been narrowed to Solana:
- `packages/contracts` accepts only Solana token/wallet IDs and Solana transaction signatures;
- Node Intelligence rejects non-Solana chain transaction evidence;
- X Collector's optional JSON importer and database adapter accept Solana only;
- TG graph extraction v5 emits only Solana address links. The historical SQL target kind `evm_address` remains readable for existing rows; it is not emitted by the current parser.

Remaining legacy paths are outside the canonical cross-source contract:
- KOL and Telegram dataset/curator modules still contain EVM address extraction or lookup code;
- `solana-wallet-warmup` retains cross-chain bridge prototype configuration.

These paths are **not a supported multi-chain product architecture** and require separate retirement/review. Existing EVM/Bitcoin historical rows are preserved; no applied SQL migration is rewritten by this change.

The Solana-only decision does not change the independent source ownership model: X and TG remain social evidence sources; Blockchain remains a logical module inside Solana Launcher until an explicit extraction decision is implemented. See [ARCHITECTURE_AS_IS_20261101](ARCHITECTURE_AS_IS_20261101.md) and [ARCHITECTURE_TARGET_20261101](ARCHITECTURE_TARGET_20261101.md).


## 2026-11-04 follow-up — inbox identity and source delivery

The current PR #212 integration candidate contains X/TG/Blockchain producer adapters and a synthetic producer-to-consumer test. This is offline/CI evidence, not live provider validation.

The candidate adds an additive Intelligence schema revision 017 for inbox payload fingerprints. New intelligence_inbox rows store SHA-256 of the complete normalized RegistryEvent, including sorted entity references and evidence provenance. A repeated source_system/event_kind/event_key is a duplicate only when schema version, evidence source ID and payload fingerprint all match. A changed entity set or evidence revision is rejected as an identity collision before source ACK. Legacy rows with payload_sha256 NULL are not silently accepted as duplicates.

For an existing destination, apply migration 017_inbox_payload_fingerprint.sql to the isolated/approved Intelligence database before enabling source claims. The bounded backfill utility reads retained source outbox rows in read-only transactions and, only when explicitly opted in, writes the fingerprint column in the destination. It does not claim, ACK, migrate or mutate source databases. Rows whose original source event is missing or ambiguous remain unverified and must not be guessed.

checkDestination now fails closed when the inbox fingerprint column is absent. New installations receive the column in migration 001; existing installations require additive migration 017. Migration 007 remains optional where pgvector is not installed.

During a staged rollout where migration 010 is present but migration 018 has not yet added revision coalescing, source delivery writes invalidations using migration 010's event-key uniqueness and audit log. It must not ACK a revision while silently skipping the queue. After migration 018 is applied, delivery uses the evidence-level coalescing key; the legacy path may temporarily retain multiple rows for separate revisions. If migration 018 has only partially added its columns, delivery still uses event-key uniqueness and populates any newly-added `coalesce_key` with the event key, preserving the ability to finish building the coalescing index without creating duplicate coalescing keys.

The foreground Intelligence supervisor remains opt-in. Its existence does not prove a persistent production service, live source access or automatic restart after host reboot.

## 2026-12-02 producer autonomy implementation proposal

The branch feat/intelligence-producer-autonomy-20261202 adds an optional
foreground producer scheduler. X and TG use bounded existing mint-verification
entrypoints; Blockchain remains an outbox-delivery source, not a new collector.
The scheduler uses an X cursor in Intelligence PostgreSQL, a shared daily RPC
reservation ledger, a PostgreSQL advisory lock, child timeouts and sanitized
result reporting. It requires additive migration 022 and remains default-off.

This is source-code implementation only. CI and live provider execution must
be recorded separately. No production source, destination, credentials, RPC,
migration or Windows task has been accessed or activated. Full historical
coverage and production operation remain NOT VERIFIED. See the operator
procedure at [INTELLIGENCE_PRODUCER_AUTONOMY](../operations/INTELLIGENCE_PRODUCER_AUTONOMY.md).
