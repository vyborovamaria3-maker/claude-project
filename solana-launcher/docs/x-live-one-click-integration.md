# X live public one-click source candidate (base #403 461b4e80)
 
Status: source-only; OFF by default, not locally installed, not pushed, no real search in tests.
 
## Current evidence
- Local collector health 200, accounts 0, workers 0. Archive is separate and stale.
- One actual standard X web search through the user's existing state/VPN yielded HTTP 200 and account-switcher marker, no login wall/challenge; results did not render/terminal empty did not appear. This is **inconclusive**, not proof of no posts.
- Existing legacy X refresh/collector endpoints mutate persistence and are not enabled for this read-only profile.
 
## Contract and safety
- Explicit user Analyze click: exact same-origin subscriber-only POST /api/trade/x-live?mint=<canonical>. No extra user action/tab click/prefetch. Backend POST /api/v1/social/x/public-query/<mint> verifies generation-aware subscription before signed request.
- Separate spool /run/potapoff-x-spool and independently generated private key, never share Telegram key or mount. Host has one existing app state, no credential export to Docker/browser/client, one search globally per 60s, 120s bounded success cache, 16 entries, signed request expiry 45s. No posting, account rotation, joins, scraping workaround, private messages, or automatic retry.
- Search exact address; ticker only from the existing bounded exact-Solana-base-pair metadata adapter, independently signed for X and mint-bound, fresh <=60s. Unknown ticker = exact address only; cashtag-only rows are contextual, never exact token evidence. The dedicated proof key must be provisioned securely in the Next and read-only X sidecar only; do not generate fake proofs or accept browser-provided ticker.
- Authenticated search discovery does not read post text. Up to 3 candidate URLs independently checked in fresh guest context. Only an actually publicly rendered matching status is accepted. Guest wall, challenge, timeout or unknown visibility -> inconclusive. Explicit terminal empty only from authenticated search empty state. A successful account switcher alone is not empty. No public text persisted/exported: canonical author+status URL+timestamp+match marker only.
- Browser hard timeout 23s, RAM preflight >=1800 MiB, watchdog 1100 MiB; host command timeout30s, backend 41s, Next42s, coordinator 45s. No retry/fallback. User approval needed for actual official X API plan if guest verification consistently unavailable.
 
## Shared edits (coordinate with TG change)
1. Include new `x_public_query.router` in existing `telegram_intelligence.social_router`, without replacing Telegram handler. Existing subscriber auth generation and sidecar #402 read-only DB remain. Route exactly POST only, no broad ingress mutation.
2. In `unified-source-loaders.ts`, add `import {normalizeXLive,type XLiveReport} from "./x-live-view";`, `twitterLive:XLiveReport` in UnifiedValues, and loader:
 
```ts
twitterLive:ctx=>request(ctx,"/api/trade/x-live?mint="+encodeURIComponent(ctx.mint),"POST",raw=>{
 const data=normalizeXLive(raw,ctx.mint);
 const phase=data.status==="evidence"?"partial":data.status==="empty"?"empty":"unavailable";
 return {phase,data,reason:phase==="unavailable"?"unavailable":undefined};
},get),
```
 
3. `page.tsx` set `twitterLive:45000` timeout. Ensure all hardcoded slot/default/status/test lists add this one new source, no reordering or extra clicks. Pass slot from main coordinator through UnifiedAnalysisPanels to XIntelligencePanel; render XLiveEvidencePanel after top verdict and before historical stats. Overview/AI must keep exact public evidence vs historical/cashtag/unknown separate; do not score unverified or count twice. Existing archive/dossier calls remain untouched.
4. Caddy exactly existing frontend upstream and narrow allowlist for POST /api/trade/x-live valid canonical query with same-origin browser metadata (same pattern as approved Telegram route). Router exactly POST /api/v1/social/x/public-query/<canonical> to isolated RO subscriber sidecar/backend; preserve all other old routes and guards. No generic POST exemption, no public host port. No DB migration, no provider API key.
5. Provision private X spool mount + bearer locally. Host runner uses existing app-approved storage state path via X_PUBLIC_STORAGE_STATE, absolute Playwright module/browser path, existing VPN proxy only when user configured. X_PUBLIC_TICKER_PROOF_KEY is a separate private metadata sign/verify key; absent exact only. Windows dedicated task single-instance, restricted ACL, bounded job-object process tree so timeout cannot orphan browser children, no auto account signup/login. User-operated login if existing state expires. Set X_PUBLIC_SEARCH_ENABLED=1 only after complete fixture CI, real authenticated positive public control approved independently, and reversible deployment.
 
## Test matrix
- Node reader pure test: canonical mint, bound fresh ticker, literal vs context, unknown/explicit empty, duplicate, visibility guard, cooldown/cache.
- Python exact signed bridge: malformed/foreign protocol, public proof, matching identity and cleanup. Backend actual subscriber auth, strict TS, route tests, Playwright one-click and host fixture should run in separate Draft PR after user approval. Existing #403 and all prior tests must pass.
- **No claim of live functionality** until actual positive control successfully renders public status or authorized official X API is configured. No repeated user search to manufacture evidence.
