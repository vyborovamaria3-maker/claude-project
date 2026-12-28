# Unified X/KOL: local-only source patch
For the single Analyze action, run `GET /api/trade/x-archive-evidence?mint=<canonical-base58>` and `GET /api/trade/kols?mint=<canonical-base58>` once in parallel. Select no ticker and no secondary Analyze; switching tabs only renders a result. UI and Helius/TG changes are separate. No AI calls, trade transactions, provider-plan changes or wallet operations are included.

- X: use independently authenticated local archive only. Up to 20 public post links and 1 sentinel, case-sensitive. `sampleCount=0` means this database has no indexed links; `task_context/probable` is not a literal post mention. `liveStatus=not_verified`, `complete=false`; 503 unknown, 429 respect Retry-After. First cached positives 45s / negatives 10s; no failure caching.
- KOL: `localKol` is a projection of the site's authenticated `/api/v1/kols/token/{mint}`. Exact address, Solana chain, up to 7 days, point-in-time attribution. `empty`=no qualifying recent attributed stored events; `historical`=older local records exist (not necessarily qualifying); `unavailable`=unknown. Sanitized bounded evidence, not proof of wallet ownership or realized profit. No duplicate provider request per tab, no user credential logged/cached. Credentials stay on the configured backend origin (no redirect). Server caches separated by credential fingerprint + mint after subscription auth.
- Separate GMGN Smart Money feed: `configured`, `gmgnStatus`, `kolTrades`, `smartMoneyTrades`, `liveSignals` describe GMGN only. Neither KOL receipts nor FOMO snapshots imply Smart Money trades. An API key alone does not permit an outbound request. Default serves only a recent existing GMGN snapshot. `POTAPOFF_GMGN_INCLUDED_READS=1` is an explicit operator switch only for independently confirmed included reads/consent (keep off otherwise). With the opt-in the existing max-200 global samples are filtered by exact mint, not complete token history; per-feed timestamps, malformed feeds/errors, TTL and no automatic retries. Never provision a key or change a plan here.

## Optional private login for exactly one X reader, on Windows only

Current archive works without this step. No live X collector is enabled or started by this patch. A browser-login cookie on a site is not official API credit.

1. From the same network the collector will use, verify X is reachable directly with default certificate verification. Last one-shot direct HEAD on this laptop timed out during HTTPS, so do **not** retry account logins until the route is restored. No proxy edits/rotation, no copied cookies, no challenges handled in code.
2. With the owner present, run the supplied helper in a normal PowerShell window; do not put any password, cookie, OTP, key or token in it or in chat. Replace `<patch>` with the installed patch location, and `<collector-root>` with the local x-collector project directory:
   ```powershell
   node "<patch>\ops\x-kol\open-private-x-reader.cjs" --open "<collector-root>"
   ```
   The helper does one unauthenticated HTTPS preflight, checks only a single fixed unused label `potapoff-direct-reader` and collector role support read-only, then requests OPEN. Sign in personally to **your existing authorized X account** only in the newly opened first-party X window; SAVE commits only through the project's original private registration dialog. The app seals its own new session, does not import an existing browser profile or print credentials. Do not select publishing; no other stored account/proxy is changed. If that label is already present, stop and inspect status instead of registering another. If X shows a lock, quota, security challenge or denies access: stop; do not rotate account or proxy.
3. Stored login alone is *not an active collector*. Before enabling any worker, confirm the official access terms/plan, one-account exact public-source scope, no DMs/groups/publication, an explicit provider allowance and a single approved bounded positive/negative control. A fresh worker heartbeat *and* actual scoped evidence are needed to report live coverage. The historical FOMO rows are metadata only; no raw payload access. Do not enable a dispatcher over all seven accounts.

No runtime/live deployment or schema writes are needed to run offline tests:
```
node --test tests/unified-x-kol.test.mjs
```
Use project dependencies. Validate strict TypeScript and existing authenticated site path after frontend rebuild. Do not expose a management port or disable auth/MFA/Caddy policy.
