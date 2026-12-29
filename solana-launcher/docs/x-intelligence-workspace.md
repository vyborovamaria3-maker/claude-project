# X Intelligence workspace

The shared Analyze coordinator now reads `/api/trade/x-dossier?mint=...` once, independently of other sources, with existing cancellation, stale run checks, deduplication and 15 second deadline. No view-level API calls, live X scan, paid AI request or archive mutation. The legacy archive is retained in a collapsed disclosure, including manual AI opt-in; its task-context associations are separate from exact-mint proof.

The verdict remains above author selection. Bounded public evidence only; counts are within the saved sample, never complete market or X coverage. First means first observed; timing comparison is noncausal. Historical cohorts are strictly before the first observed current-token post. Aggregates require at least 20 eligible measured unique mints and 10 UTC publication days; thin/unknown observations remain separate. Historical simulated net returns are not author PnL. Unproven rug, wallet/DEV ownership, audience quality, paid coordination, independence, sentiment, edits/deletions and holdout alpha are explicitly unknown. The 39-label catalog is sourced from `analysis-feature-provenance.json` at base #402.

Tests use synthetic fixtures only. CI must run strict frontend build, the existing unified regression script and search-bar Playwright flow.
