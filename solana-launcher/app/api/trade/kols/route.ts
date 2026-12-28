import { NextRequest, NextResponse } from "next/server";
import { requireProdAuth } from "@/lib/routeAuth";
import { getSnapshot, runtimeGmgnApiKey } from "@/lib/trade/gmgn-ai-source";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CACHE_TTL_MS = 90_000;
export async function GET(request: NextRequest) {
  const denied=await requireProdAuth(request); if(denied) return denied;
  const mint = request.nextUrl.searchParams.get("mint")?.trim() || "";
  if (!MINT_RE.test(mint)) {
    return NextResponse.json({ available: false, error: "invalid mint" }, { status: 400 });
  }

  if (!runtimeGmgnApiKey()) {
    return NextResponse.json({
      available: false,
      configured: false,
      error: "GMGN_API_KEY is missing in frontend runtime",
      mint,
      kolTrades: [],
      smartMoneyTrades: [],
      liveSignals: [],
    });
  }

  try {
    const snapshot = await getSnapshot();
    const kolTrades = snapshot.kol.filter((row) => row.tokenAddress === mint);
    const smartMoneyTrades = snapshot.smart.filter((row) => row.tokenAddress === mint);
    const liveSignals = snapshot.live.filter((row) => row.tokenAddress === mint);

    return NextResponse.json({
      available: kolTrades.length > 0 || smartMoneyTrades.length > 0 || liveSignals.length > 0 || snapshot.errors.length === 0,
      configured: true,
      mint,
      kolTrades,
      smartMoneyTrades,
      liveSignals,
      errors: snapshot.errors,
      stale: snapshot.stale,
      cacheTtlMs: CACHE_TTL_MS,
      fetchedAt: snapshot.fetchedAt,
    });
  } catch (error) {
    return NextResponse.json({
      available: false,
      configured: true,
      mint,
      kolTrades: [],
      smartMoneyTrades: [],
      liveSignals: [],
      error: "GMGN data unavailable",
    }, { status: 502 });
  }
}
