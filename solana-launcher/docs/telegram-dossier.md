# Telegram channel dossier (saved public archive)

Base: POTAPoff #399, `8adca7e9d578d55fd3e4da1a59404c3d03386287`.

## Read path

The single analysis run requests `GET /api/trade/telegram-dossier?mint=<exact 32-byte Base58 mint>`. It is same-origin, rate-limited (6/minute), and always checks the existing subscription access decision even outside production. It forwards only the authenticated subscriber bearer to the canonical backend, one bounded GET to `/api/v1/telegram/token/{mint}/dossier`, never redirects or retries. The backend independently requires `get_current_subscriber`. The response is private/no-store, limited to 512 KiB, and projected onto an explicit wire allowlist. Old backend versions safely return unavailable (no fake zero).

The backend does **SELECT only** on the existing local Core archive: `telegram_token_mentions`, `telegram_messages`, `telegram_channels`, `telegram_calls` and explicitly public-provenance `social_events`. No new migrations. It never uses a Telegram session, collector, raw private sender identifier, provider, paid AI or price API. Public proof requires a canonical `https://t.me/{handle}/{message_id}` matching the saved source handle, literal exact mint, public broadcast metadata + trusted saved collector, or an explicitly verified public-event marker. Generic MTProto events, imports, private groups and mismatched links/mints are excluded. Channel label is the public handle, not a stored free-text title. History requires one unambiguous channel ID from a verified current saved message; handle-only public events never attach historical identities, even if a channel with the same handle exists. Excerpts are bounded and redacted, omit sensitive/multi-mint context. Text similarity uses Unicode normalization, strips links/addresses, requires substantial overlap in a 15m prior window, and is only an observed hypothesis. Forward links require explicit public handle/link, not a display name. Direct X status/profile links indicate a public link was present, not person/DEV/wallet control.

No output claims full Telegram coverage. Maximum 100 posts, 12 dossier channel cards, ≤150 archive rows per channel in the prior 90 days, ≤200 distinct peer mints and ≤1500 peer rows, 20 per-call proof rows per channel; caps are reported. Two concurrent backend reads, seven-second deadline; no work persists after request. A DB/source error is unavailable, an empty usable query is an explicitly bounded absence of saved evidence.

## Analytics and definitions

- Current `asOf` is read UTC time, historical `history.asOf` is the earliest observed selected-token public record. The selected mint is excluded from all history. Prior history is first exact archived explicit call per channel/mint within preceding 90d, not global first ever. Edited messages without original version cannot establish historic first-call timing; the observed edit timestamp is used for the current text. Explicit-call labels are existing parser heuristics, not investment orders.
- Trusted historical v2 outcome windows must be complete, have matching horizon target, a close within its allowed tolerance, a stored pre-cutoff computation timestamp; evaluated/corrected-after-cutoff data is not used. Price return from saved causal entry and close USD price only; cap peaks never relabeled as price peaks. Peak/close-to-observed-peak drawdown and 2x/5x use the same measured price subset (otherwise unknown). User's actual profits, MAE and true maximum drawdown are not measured by this archive. No fabricated 72h result when v19 only provides through 24h.
- Mature outcome counts use the stored 72h v19 classification only when observation/evaluation is proven prior to cutoff, causal baseline and full-window flags present, classification consistent with recorded observed multiple and collapse. A win is observed ≥2x; rug-like is ≥80% fall from observed peak, not proved fraud. Win-then-rug can contribute to both categories. Unproven outcomes stay null/pending; no zero-valued unknown records.
- Prior 24h price-close summaries by 7/30/90d (nested periods), UTC weekdays and six-hour bins, market-cap ranges and lexical topic evidence. Market-cap entry uses saved prior snapshot known before the cutoff (v19 lookback ≤90m); this is not execution price. Narrative terms are literal lexical hints, overlapping not mutually exclusive and not semantic AI claims.
- Fixed-horizon medians, positive/2x/5x rates, Wilson 95% positive-close confidence intervals withheld for fewer than 5 measured samples. Historical win/rug rates also withheld below n=5. Per-call proof rows include actual measured price return when available, independent of aggregate disclosure thresholds. Rank and lead time only in same-mint sources with ≥2 distinct observed channels and untruncated peer evidence; n disclosed; no all-Telegram ranking.
- Unsupported in the current saved archive: comparable-market alpha, realistic fill/slippage, liquidity/creation age, time-to-2x/MAE/MDD, revision/deletion history, verified owner/DEV-wallet relationship, source independence, paid campaign proof. These stay null with explicit limitations. The dossier cannot repair missing historic datasets merely by changing UI.

## Deployment/testing

This source-only patch requires both the new frontend image AND rebuilt FastAPI backend for the new subscriber path. It does not activate collection or perform DB migrations. Existing endpoints/guards unchanged apart from one new GET. Do not point the reader to other archives without verifying their public-source/field compatibility.

```sh
# from solana-launcher/backend, where project dev deps are installed
pytest tests/test_telegram_dossier_model.py tests/test_telegram_dossier_api.py
ruff check app/services/telegram_dossier_model.py app/services/telegram_dossier_reader.py app/api/v1/telegram_intelligence.py tests/test_telegram_dossier_model.py tests/test_telegram_dossier_api.py
# from solana-launcher (Node22.24+/24 type stripping)
node --experimental-strip-types --test tests/telegram-dossier-request.test.mjs
```

The source-only cloud run verified pure Python (11/11), gateway HTTP with mocked strict subscription (6/6), and Python builder → Next projection → actual frontend normalizer (evidence+empty; historical proof rows+X link). SQLAlchemy/aiosqlite/Ruff could not be installed in the isolated cloud package environment, so full real SQLite FastAPI tests and Ruff remain CI-required. No real data, credentials, external provider calls or paid sources were used.

