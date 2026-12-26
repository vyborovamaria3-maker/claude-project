import { NextRequest, NextResponse } from "next/server";
import { getKols } from "@/lib/kols/resolver";
import { ReadCacheBusyError, ReadThroughCache } from "@/lib/read-through-cache.mjs";
import type { KolListResponse, KolProfile, KolWallet } from "@/lib/kols/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BACKEND_BASE = (process.env.BACKEND_URL || "http://backend:8000").replace(/\/$/, "");
const KOL_INTERNAL_KEY = process.env.KOL_INTERNAL_KEY || (
  process.env.NODE_ENV !== "production"
    ? process.env.BACKEND_API_KEY || process.env.INTERNAL_API_KEY || ""
    : ""
);

type InternalMetric = {
  timeframeDays: number;
  source?: string;
  realizedPnlUsd?: number | null;
  winRate?: number | null;
  wins?: number | null;
  losses?: number | null;
  lastTradeAt?: string | null;
};

type InternalMetricItem = {
  address: string;
  chain: "solana";
  metrics: InternalMetric[];
};

type InternalMetricResponse = { items?: InternalMetricItem[] };

type TradeCoverageResponse = {
  status?: "no_attributed_wallets" | "ingestion_disabled" | "ingestion_missing" | "partial" | "covered" | string;
  attributedSolanaWallets?: number;
  walletsWithTradeHistory?: number;
  walletsAttempted?: number;
  eventRows?: number;
  coverageRatio?: number;
  latestEventAt?: string | null;
  provider?: {
    source?: string;
    configured?: boolean;
    status?: string;
    detail?: string | null;
    lastSuccessAt?: string | null;
    lastErrorAt?: string | null;
  };
};

function parseTimeframe(value: string | null): 1 | 7 | 30 {
  return value === "1" || value === "30" ? Number(value) as 1 | 30 : 7;
}

function parseBoolean(value: string | null) {
  return value === "1" || value === "true";
}

type KolQueryOptions = {
  query: string;
  timeframe: 1 | 7 | 30;
  limit: number;
  minConfidence: number;
  verifiedOnly: boolean;
  exactQuery: boolean;
};

const KOL_RESPONSE_TTL_MS = 20_000;
const KOL_RESPONSE_MAX_STALE_MS = 120_000;
const KOL_RESPONSE_MAX_ENTRIES = 64;
const kolResponseCache = new Map<string, { payload: KolListResponse; cachedAt: number }>();
const kolRequestsInFlight = new ReadThroughCache<string, KolListResponse>(Date.now, { maxEntries: 0, maxPending: 8 });

function canonicalizeProfileForPersistence(profile: KolProfile): KolProfile {
  return {
    ...profile,
    wallets: profile.wallets.map((wallet) => (
      wallet.chain === "ethereum"
        ? { ...wallet, address: wallet.address.toLowerCase() }
        : wallet
    )),
  };
}

async function persistKols(payload: KolListResponse, exactQuery: boolean) {
  if (!KOL_INTERNAL_KEY || payload.items.length === 0) return;
  const items = (exactQuery ? payload.items : payload.items.slice(0, 50))
    .map(canonicalizeProfileForPersistence);
  try {
    const response = await fetch(`${BACKEND_BASE}/api/v1/kols/internal/sync`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-KOL-Internal-Key": KOL_INTERNAL_KEY,
      },
      body: JSON.stringify({ items, sourceStatus: payload.sourceStatus }),
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) throw new Error(`KOL sync HTTP ${response.status}`);
  } catch {
    // Persistence is enrichment only. Fresh public-source lookup must remain usable
    // when the backend is unavailable or migrations have not been applied yet.
  }
}

function applyInternalMetric(wallet: KolWallet, metric: InternalMetric) {
  const days = metric.timeframeDays;
  if (days === 1) {
    if (metric.realizedPnlUsd != null) wallet.metrics.realizedPnl1dUsd = metric.realizedPnlUsd;
    if (metric.wins != null) wallet.metrics.wins1d = metric.wins;
    if (metric.losses != null) wallet.metrics.losses1d = metric.losses;
    if (metric.winRate != null) wallet.metrics.winRate1d = metric.winRate;
  } else if (days === 7) {
    if (metric.realizedPnlUsd != null) wallet.metrics.realizedPnl7dUsd = metric.realizedPnlUsd;
    if (metric.wins != null) wallet.metrics.wins7d = metric.wins;
    if (metric.losses != null) wallet.metrics.losses7d = metric.losses;
    if (metric.winRate != null) wallet.metrics.winRate7d = metric.winRate;
  } else if (days === 30) {
    if (metric.realizedPnlUsd != null) wallet.metrics.realizedPnl30dUsd = metric.realizedPnlUsd;
    if (metric.wins != null) wallet.metrics.wins30d = metric.wins;
    if (metric.losses != null) wallet.metrics.losses30d = metric.losses;
    if (metric.winRate != null) wallet.metrics.winRate30d = metric.winRate;
  }
  if (metric.lastTradeAt && (!wallet.metrics.lastTradeAt || metric.lastTradeAt > wallet.metrics.lastTradeAt)) {
    wallet.metrics.lastTradeAt = metric.lastTradeAt;
  }
  if (metric.source) wallet.metrics.internalSource = metric.source;
}

async function mergeInternalMetrics(payload: KolListResponse) {
  if (!KOL_INTERNAL_KEY) return;
  const addresses = Array.from(
    new Set(
      payload.items.flatMap((profile) =>
        profile.wallets
          .filter((wallet) => wallet.chain === "solana")
          .map((wallet) => wallet.address),
      ),
    ),
  ).slice(0, 500);
  if (addresses.length === 0) return;

  try {
    const response = await fetch(`${BACKEND_BASE}/api/v1/kols/internal/metrics`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-KOL-Internal-Key": KOL_INTERNAL_KEY,
      },
      body: JSON.stringify({ addresses }),
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) throw new Error(`internal metrics HTTP ${response.status}`);
    const data = (await response.json()) as InternalMetricResponse;
    // Solana base58 addresses are case-sensitive. Never lowercase them for identity joins.
    const lookup = new Map(
      (data.items ?? []).map((item) => [item.address, item.metrics] as const),
    );
    let mergedWallets = 0;
    for (const profile of payload.items) {
      for (const wallet of profile.wallets) {
        if (wallet.chain !== "solana") continue;
        const metrics = lookup.get(wallet.address);
        if (!metrics?.length) continue;
        for (const metric of metrics) applyInternalMetric(wallet, metric);
        mergedWallets += 1;
      }
    }
    payload.sourceStatus.push({
      source: "Internal KOL event metrics",
      ok: true,
      detail: `${mergedWallets} wallet metric set(s) merged`,
    });
  } catch (error) {
    payload.sourceStatus.push({
      source: "Internal KOL event metrics",
      ok: false,
      detail: error instanceof Error ? error.message : "internal KOL metrics unavailable",
    });
  }
}

function coverageDetail(data: TradeCoverageResponse) {
  const attributed = data.attributedSolanaWallets ?? 0;
  const covered = data.walletsWithTradeHistory ?? 0;
  const events = data.eventRows ?? 0;
  const provider = data.provider?.status || "unknown";
  const latest = data.latestEventAt ? ` · latest ${data.latestEventAt}` : "";
  return `${data.status || "unknown"} · ${covered}/${attributed} wallets · ${events} events · provider ${provider}${latest}`;
}

async function mergeTradeCoverage(payload: KolListResponse) {
  if (!KOL_INTERNAL_KEY) {
    payload.sourceStatus.push({
      source: "KOL trade ingestion",
      ok: false,
      detail: "KOL_INTERNAL_KEY is not configured; local event coverage is unavailable",
    });
    return;
  }

  try {
    const response = await fetch(`${BACKEND_BASE}/api/v1/kols/internal/trade-coverage`, {
      headers: { "X-KOL-Internal-Key": KOL_INTERNAL_KEY },
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) throw new Error(`trade coverage HTTP ${response.status}`);
    const data = (await response.json()) as TradeCoverageResponse;
    const status = data.status || "unknown";
    const providerStatus = data.provider?.status || "unknown";
    const coverageHealthy = status === "covered" || status === "partial" || status === "no_attributed_wallets";
    const providerHealthy = providerStatus !== "error" && providerStatus !== "disabled";
    payload.sourceStatus.push({
      source: "KOL trade ingestion",
      ok: coverageHealthy && providerHealthy,
      detail: coverageDetail(data),
    });
  } catch (error) {
    payload.sourceStatus.push({
      source: "KOL trade ingestion",
      ok: false,
      detail: error instanceof Error ? error.message : "trade ingestion coverage unavailable",
    });
  }
}

async function refreshKols(key: string, options: KolQueryOptions): Promise<KolListResponse> {
  return kolRequestsInFlight.get(key, 0, async () => {
    const { exactQuery, ...queryOptions } = options;
    const payload = await getKols(queryOptions);
    await persistKols(payload, exactQuery);
    await Promise.all([
      mergeInternalMetrics(payload),
      mergeTradeCoverage(payload),
    ]);

    kolResponseCache.delete(key);
    kolResponseCache.set(key, { payload, cachedAt: Date.now() });
    while (kolResponseCache.size > KOL_RESPONSE_MAX_ENTRIES) {
      const oldestKey = kolResponseCache.keys().next().value;
      if (oldestKey === undefined) break;
      kolResponseCache.delete(oldestKey);
    }
    return payload;
  });
}

export async function GET(request: NextRequest) {
  const startedAt = performance.now();
  const params = request.nextUrl.searchParams;
  const query = params.get("query")?.trim() || "";
  if (query.length > 160) {
    return NextResponse.json({ error: "Search query is too long" }, {
      status: 400, headers: { "cache-control": "private, no-store" },
    });
  }
  const timeframe = parseTimeframe(params.get("timeframe"));
  const rawLimit = Number(params.get("limit") || 100);
  const rawMinConfidence = Number(params.get("minConfidence") || 0);
  const options: KolQueryOptions = {
    query,
    timeframe,
    limit: Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 100,
    minConfidence: Number.isFinite(rawMinConfidence) ? Math.max(0, Math.min(100, rawMinConfidence)) : 0,
    verifiedOnly: parseBoolean(params.get("verifiedOnly")),
    exactQuery: Boolean(query),
  };
  const key = JSON.stringify(options);
  const cached = kolResponseCache.get(key);
  const age = cached ? Date.now() - cached.cachedAt : Number.POSITIVE_INFINITY;
  const headers = (cacheState: "HIT" | "STALE" | "MISS") => ({
    "cache-control": "private, no-store, max-age=0",
    "X-Data-Cache": cacheState,
    "Server-Timing": `kols;dur=${Math.max(0, performance.now() - startedAt).toFixed(1)}`,
  });

  try {
    if (cached && age < KOL_RESPONSE_TTL_MS) {
      return NextResponse.json(cached.payload, { headers: headers("HIT") });
    }

    if (cached && age < KOL_RESPONSE_MAX_STALE_MS) {
      void refreshKols(key, options).catch((error) => {
        if (!(error instanceof ReadCacheBusyError)) {
          console.warn("[kols] Background refresh failed:", error);
        }
      });
      return NextResponse.json(cached.payload, { headers: headers("STALE") });
    }

    const payload = await refreshKols(key, options);
    return NextResponse.json(payload, { headers: headers("MISS") });
  } catch (error) {
    if (error instanceof ReadCacheBusyError) {
      return NextResponse.json({ error: "KOL lookup busy; retry shortly" }, {
        status: 503, headers: { "cache-control": "private, no-store", "Retry-After": "2" },
      });
    }
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "KOL lookup failed",
        items: [],
        total: 0,
        timeframe,
        generatedAt: new Date().toISOString(),
        sourceStatus: [],
      },
      { status: 502, headers: { "cache-control": "private, no-store, max-age=0" } },
    );
  }
}
