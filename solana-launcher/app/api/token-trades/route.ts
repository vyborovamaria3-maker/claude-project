import { NextRequest, NextResponse } from "next/server";
import { isLocalReadBridge } from "@/scripts/local-token-evidence.cjs";
import { PublicKey } from "@solana/web3.js";
import { ReadCacheBusyError, ReadThroughCache } from "@/lib/read-through-cache.mjs";

// data-tag: api.token_trades
// Proxy to swap-api.pump.fun/v2/coins/{mint}/trades — public, real on-chain.
// frontend-api.pump.fun was used previously but now returns 530 (blocked).
//
// Returns trades normalized to the legacy shape consumed by useTradeStream:
//   { signature, sol_amount (lamports), token_amount (micro-tokens), is_buy,
//     timestamp (unix seconds), user, usd_market_cap?, slot? }

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const tradeCache = new ReadThroughCache<string, unknown[]>(Date.now, { maxEntries: 512, maxPending: 64 });
const CACHE_TTL = 250; // 250ms — low-latency cache for realtime charting

type V2Trade = {
  tx: string;
  timestamp: string;        // ISO 8601
  userAddress: string;
  type: "buy" | "sell";
  program?: string;
  priceUsd: string;
  amountUsd: string;
  amountSol: string;
  baseAmount: string;        // token units (already decimal-adjusted)
  quoteAmount: string;       // SOL
};

type V2Resp = { trades?: V2Trade[]; pagination?: { hasMore?: boolean; nextCursor?: string } };

export async function GET(req: NextRequest) {
  const mint = req.nextUrl.searchParams.get("mint")?.trim() || "";
  const parsedLimit = Number(req.nextUrl.searchParams.get("limit") || 50);
  const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(Math.trunc(parsedLimit), 100)) : 50;
  if (!mint) return NextResponse.json({ error: "mint required" }, { status: 400 });
  try {
    if (new PublicKey(mint).toBase58() !== mint) throw new Error("non-canonical mint");
  } catch {
    return NextResponse.json({ error: "invalid Solana mint" }, { status: 400 });
  }

  if (isLocalReadBridge()) {
    // The old Pump.fun v2 live feed returned HTTP 410 on this local setup.
    // Do not repeatedly poll a retired endpoint or masquerade a bounded
    // historical sample as a live feed. Analysis displays verified history.
    return NextResponse.json({ error: "live_trade_feed_unavailable", source: "pumpfun_legacy_endpoint_unavailable", live: false }, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }
  const cacheKey = `${mint}:${limit}`;
  try {
    const normalized = await tradeCache.get(cacheKey, CACHE_TTL, async () => {
      const r = await fetch(
        `https://swap-api.pump.fun/v2/coins/${encodeURIComponent(mint)}/trades?limit=${limit}`,
        { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(8_000) }
      );
      if (!r.ok) throw new Error("Trade provider unavailable");
      const data = (await r.json()) as V2Resp;
      if (!Array.isArray(data.trades)) throw new Error("Invalid trade provider response");
      const trades = data.trades;

      // Normalize to legacy shape — useTradeStream expects sol_amount in lamports,
      // token_amount in micro-tokens, timestamp in unix seconds.
      return trades.map(t => {
        const timestampMs = Date.parse(t.timestamp);
        return {
          signature: t.tx,
          sol_amount: Math.round((Number(t.amountSol) || 0) * 1e9),
          token_amount: Math.round((Number(t.baseAmount) || 0) * 1e6),
          is_buy: t.type === "buy",
          timestamp: Number.isFinite(timestampMs) ? Math.floor(timestampMs / 1000) : null,
          user: t.userAddress,
          priceUsd: Number(t.priceUsd) || 0,
          amountUsd: Number(t.amountUsd) || 0,
          program: t.program,
        };
      });

    });
    return NextResponse.json(normalized, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ReadCacheBusyError) {
      return NextResponse.json({ error: "Trade service busy" }, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "1" } });
    }
    return NextResponse.json({ error: "Trade provider unavailable" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
