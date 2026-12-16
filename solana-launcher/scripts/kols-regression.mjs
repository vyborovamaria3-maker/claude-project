import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const assert = (condition, message) => {
  if (!condition) throw new Error(`[kols-regression] ${message}`);
};

const proxy = read("proxy.ts");
const siteDesign = read("lib/siteDesign.ts");
const sidebar = read("components/SidebarNav.tsx");
const router = read("backend/app/api/v1/router.py");
const models = read("backend/app/models/kol_intelligence.py");
const migration23 = read("backend/alembic/versions/0023_kol_intelligence.py");
const migration24 = read("backend/alembic/versions/0024_kol_trade_events.py");
const internalApi = read("backend/app/api/v1/kols_internal.py");
const coverageApi = read("backend/app/api/v1/kols_coverage.py");
const ingestion = read("backend/app/services/kol_trade_ingestion.py");
const metrics = read("backend/app/services/kol_metrics.py");
const intelligence = read("backend/app/services/kol_intelligence.py");
const kolMetrics = read("backend/app/services/kol_metrics.py");
const kolTradeIngestion = read("backend/app/services/kol_trade_ingestion.py");
const kolsInternal = read("backend/app/api/v1/kols_internal.py");
const backtest = read("backend/app/services/kol_backtest.py");
const advanced = read("backend/app/api/v1/advanced_intelligence.py");
const tasks = read("backend/app/tasks/kols.py");
const celery = read("backend/app/tasks/celery_app.py");
const page = read("app/trade/kols-twitter/page.tsx");
const resolver = read("lib/kols/resolver.ts");
const audienceRoute = read("app/api/kols/audience-quality/route.ts");
const audiencePanel = read("components/trade/KOLAudienceQualityPanel.tsx");
const audiencePage = read("app/trade/kols-twitter/[handle]/page.tsx");
const audienceScore = read("lib/trade/audience-quality-score.ts");
const twitterScraper = read("lib/trade/twitter-scraper.ts");
const authorImpactRoute = read("app/api/trade/twitter-author-impact/route.ts");
const backtestPanel = read("components/trade/KOLBacktestPanel.tsx");
const relatedWalletPanel = read("components/trade/KOLRelatedWalletsPanel.tsx");
const tokenFlowPanel = read("components/trade/KOLTokenFlowPanel.tsx");

assert(proxy.includes('"/api/kols"'), "KOL API must remain protected and rate limited");
assert(
  proxy.includes('{ prefix: "/api/kols/backtest", limit: 3 }'),
  "KOL backtest must keep its strict rate limit",
);
assert(
  siteDesign.includes('{ href: "/trade/kols-twitter", labelKey: "nav.xAnalysis", icon: "twitter", tag: "nav.kols_twitter" }'),
  "KOL workspace must be registered in shared trade navigation",
);
assert(!sidebar.includes("KOLS_TWITTER_NAV_ITEM"), "Sidebar must use shared navigation only");
assert(
  page.includes("<KolsTwitterPanel />") &&
    page.includes("<KOLTokenFlowPanel />") &&
    page.includes("<KOLBacktestPanel />") &&
    page.includes("<KOLLiveTradeFeed />"),
  "KOL workspace must include directory, token flow, backtest and live feed",
);

assert(
  migration23.includes('revision = "0023_kol_intelligence"') &&
    migration23.includes('down_revision = "0022_merge_discovery_lock"'),
  "KOL schema must extend the canonical production Alembic head",
);
assert(
  migration24.includes('revision = "0024_kol_trade_events"') &&
    migration24.includes('down_revision = "0023_kol_intelligence"') &&
    migration24.includes('"kol_trade_events"') &&
    migration24.includes('"next_cursor"') &&
    migration24.includes('"backfill_complete"'),
  "KOL event ledger must be the next canonical migration",
);
assert(
  models.includes("class KOLTradeEvent") &&
    models.includes("class KOLTradeSyncState") &&
    models.includes('name="uq_kol_trade_event_wallet_tx_index"'),
  "KOL event ledger must keep database idempotency and sync state",
);

assert(router.includes("kols_coverage.router") && router.includes("kols_backtest.router"), "KOL routers must be registered");
assert(internalApi.includes('alias="X-KOL-Internal-Key"'), "KOL internal API must use scoped auth");
assert(
  internalApi.includes("len(expected) < 32") && internalApi.includes("hmac.compare_digest(expected, backend_key)"),
  "KOL key must be strong and distinct from the backend master key",
);
assert(
  coverageApi.includes("KOLTradeEvent") && coverageApi.includes("KOLTradeSyncState"),
  "KOL coverage must reflect event ingestion state",
);
assert(
  ingestion.includes("SOLANA_TRACKER_API_KEY") &&
    ingestion.includes("session.begin_nested()") &&
    ingestion.includes("with_for_update()") &&
    ingestion.includes("next_cursor"),
  "KOL ingestion must be authenticated, resumable and concurrency safe",
);
assert(
  metrics.includes("KOLTradeEvent") && metrics.includes("_fifo_realized") && metrics.includes("internal_kol_events"),
  "KOL metrics must derive from the event ledger",
);
assert(
  intelligence.includes("canonical_kol_event_rows") && intelligence.includes('"ownership_claim": False'),
  "KOL intelligence must deduplicate events and avoid ownership claims",
);
assert(
  intelligence.includes("valuation_complete") &&
    intelligence.includes("total_buy_events") &&
    intelligence.includes("total_sell_events"),
  "KOL directional signals must require complete finite USD valuation coverage",
);
assert(
  tokenFlowPanel.includes("valuation_coverage") &&
    tokenFlowPanel.includes("Net flow withheld: USD valuation incomplete"),
  "Token flow UI must explain when directional USD flow is withheld for incomplete coverage",
);
assert(
  kolMetrics.includes("KOLTradeSyncState") &&
    kolMetrics.includes("realized_metrics_complete") &&
    kolMetrics.includes("history_complete") &&
    kolMetrics.includes("first_seen_at = _as_utc(attribution.first_seen_at)"),
  "Internal wallet aggregates must be withheld until the full backfill is complete",
);
assert(
  kolTradeIngestion.includes("_parse_solana_tracker_page") &&
    kolTradeIngestion.includes("hasNextPage must be boolean") &&
    kolTradeIngestion.includes("next page has no cursor"),
  "KOL trade pagination must fail closed on malformed or incomplete cursors",
);
assert(
  kolsInternal.includes('KOLTradeEvent.chain == "solana"') &&
    kolsInternal.includes("KOLTradeEvent.occurred_at >= KOLWalletAttribution.first_seen_at"),
  "KOL live feed must exclude cross-chain and pre-attribution events",
);
assert(
  backtest.includes("KOLTradeEvent") &&
    backtest.includes('"baselineSource": "token_metric_before_signal"') &&
    !backtest.includes("trigger_trade_fallback"),
  "KOL backtest must avoid future-price leakage",
);
assert(
  tasks.includes("_REFRESH_LOCK_KEY") &&
    tasks.includes("_TRADE_SYNC_LOCK_KEY") &&
    tasks.includes("lock.acquire(blocking=False)"),
  "KOL scheduled jobs must retain distributed singleton locks",
);
assert(
  celery.includes('"sync-kol-trade-events"') &&
    celery.includes('"app.tasks.kols.sync_trade_events"') &&
    celery.includes("KOL_TRADE_SYNC_INTERVAL_SECONDS"),
  "Celery Beat must schedule KOL ingestion",
);
assert(
  advanced.includes("_safe_kol_intelligence") && advanced.includes('"status": "unavailable"'),
  "Advanced Intelligence must fail open when optional KOL enrichment fails",
);
assert(
  resolver.includes('const NEXT_ID_PROOF_URL = "https://proof-service.next.id/v1/proof"') &&
    resolver.includes("bs58.decode(trimmed).length === 32") &&
    resolver.includes("AbortSignal.timeout"),
  "KOL identity resolution must use production providers with bounded requests",
);

assert(
  audienceRoute.includes("scrapeTwitterUserTimeline") &&
    audienceRoute.includes("checkRateLimit") &&
    audienceRoute.includes("viewsKnown") &&
    audienceRoute.includes("heuristic_range_not_verified_follower_identity"),
  "Audience-quality endpoint must use bounded public X data, rate limits and explicit heuristic caveats",
);
assert(
  audiencePanel.includes("Estimated organic audience") &&
    audiencePanel.includes("View coverage") &&
    audiencePanel.includes("Individual followers are not inspected"),
  "KOL profile must display the organic-audience estimate and explain its limitations",
);
assert(
  audiencePanel.includes("Confidence describes sample quality, not probability") &&
    audiencePanel.includes("not a measured follower count or statistical confidence interval"),
  "Audience-quality UI must explain confidence and organic-range semantics",
);
assert(
  audiencePage.includes("<KOLAudienceQualityPanel handle={decodedHandle} />"),
  "Audience-quality panel must be mounted on each KOL profile detail page",
);
assert(
  audienceScore.includes("viewsCoverage") &&
    audienceScore.includes("Missing view counts are unknown") &&
    audienceScore.includes("viewsSampleCount"),
  "AQS must expose missing-view-aware coverage and sample size",
);
assert(
  audienceScore.includes("invalid_following") &&
    audienceRoute.includes("following: profilePost.authorFollowing") &&
    !audienceRoute.includes("authorFollowing ?? 0") &&
    authorImpactRoute.includes("const following = profilePost.authorFollowing;") &&
    !authorImpactRoute.includes("Number(profilePost.authorFollowing || 0)"),
  "AQS must not treat a missing following count as zero",
);
assert(
  !audienceScore.includes("bonusVerified") && !audienceScore.includes("input.verified ?"),
  "AQS must not reward a verification badge as audience-authenticity evidence",
);

assert(
  twitterScraper.includes("viewsKnown: Boolean(viewsCandidate)") &&
    twitterScraper.includes("viewsKnown: tweet.viewsKnown") &&
    twitterScraper.includes("viewsKnown: false"),
  "X timeline must distinguish an explicitly observed zero-view count from missing view data",
);
assert(
  authorImpactRoute.includes("new Date(profilePost.authorCreatedAt).getTime()") &&
    !authorImpactRoute.includes("Date.parse(String(profilePost.authorCreatedAt))"),
  "X account creation time must correctly accept numeric Unix-millisecond values",
);
assert(
  backtestPanel.includes("attributionConfidenceCaveat"),
  "Backtest UI must surface historical confidence and verification look-ahead",
);
assert(
  relatedWalletPanel.includes("sample_truncated") &&
    relatedWalletPanel.includes("Co-activity count may be incomplete"),
  "Related-wallet UI must disclose truncated temporal evidence",
);
assert(
  relatedWalletPanel.includes("Top-scoring attributed wallet") &&
    relatedWalletPanel.includes("Scores are per attributed wallet"),
  "Wallet-score UI must identify the selected wallet and avoid implying profile-wide aggregation",
);

for (const path of [
  "backend/tests/test_kol_intelligence.py",
  "backend/tests/test_kol_backtest.py",
  "backend/tests/test_kol_coverage.py",
  "backend/tests/test_kol_trade_ingestion.py",
  "backend/tests/test_kol_runtime_guards.py",
]) {
  assert(read(path).length > 500, `${path} must remain substantive`);
}

console.log("KOLS_REGRESSION_OK");
