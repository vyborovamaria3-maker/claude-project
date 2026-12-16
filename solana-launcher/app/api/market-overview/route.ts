import { NextRequest, NextResponse } from "next/server";
import { getMarketOverview } from "@/lib/marketOverview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type MarketOverviewTimeframe = "1h" | "6h" | "24h" | "7d" | "30d" | "90d" | "180d" | "365d" | "all";

function parseTimeframe(raw: string | null): MarketOverviewTimeframe {
  const allowed: MarketOverviewTimeframe[] = ["1h", "6h", "24h", "7d", "30d", "90d", "180d", "365d", "all"];
  return (allowed.includes(raw as MarketOverviewTimeframe) ? raw : "30d") as MarketOverviewTimeframe;
}

export async function GET(request: NextRequest) {
  const startedAt = performance.now();
  const timeframe = parseTimeframe(request.nextUrl.searchParams.get("timeframe"));
  const data = await getMarketOverview(timeframe);
  const durationMs = Math.max(0, performance.now() - startedAt);

  return NextResponse.json(data, {
    headers: {
      "Cache-Control": data.meta.fallback
        ? "no-store"
        : "public, max-age=30, stale-while-revalidate=120",
      "Server-Timing": `market-overview;dur=${durationMs.toFixed(1)}`,
      "X-Data-Source": data.meta.source,
      "X-Data-Updated-At": String(data.meta.updatedAt),
    },
  });
}
