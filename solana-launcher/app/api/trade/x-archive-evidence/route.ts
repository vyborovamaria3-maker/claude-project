import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { Pool } from "pg";
import { requireProdAuth } from "@/lib/routeAuth";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";
import { MAX_ARCHIVE_ROWS, readXArchive } from "@/lib/trade/x-archive-evidence.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10;
const headers = { "Cache-Control": "private, no-store" };
let pool: Pool | undefined;

function readonlyPool(): Pool | null {
  const connectionString = process.env.X_HISTORY_READ_DATABASE_URL?.trim();
  if (!connectionString) return null;
  // Dedicated column-level SELECT role only. Never supply the source owner DSN.
  // Local profile keeps this route disabled until the fixed private DB bridge is approved.
  if (!pool) {
    pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 2500,
      idleTimeoutMillis: 5000, statement_timeout: 2500, query_timeout: 3000,
      options: "-c default_transaction_read_only=on" });
    pool.on("error", () => {});
  }
  return pool;
}
export async function GET(req: NextRequest) {
  const auth = await requireProdAuth(req);
  if (auth) return auth;
  const rate = checkRateLimit("x-archive:" + getClientIp(req), 6, 60);
  if (!rate.success) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  const mint = req.nextUrl.searchParams.get("mint")?.trim() || "";
  const requested = req.nextUrl.searchParams.get("limit");
  const limit = requested == null ? MAX_ARCHIVE_ROWS : Number(requested);
  try {
    if (new PublicKey(mint).toBase58() !== mint || !Number.isInteger(limit) || limit < 1 || limit > MAX_ARCHIVE_ROWS) throw new Error();
  } catch {
    return NextResponse.json({ error: "invalid_mint_or_limit" }, { status: 400, headers });
  }
  try {
    const db = readonlyPool();
    if (!db) return NextResponse.json({ error: "archive_not_configured", live: false }, { status: 503, headers });
    return NextResponse.json(await readXArchive({ query: (sql, params) => db.query(sql, params) }, mint, limit), { headers });
  } catch {
    return NextResponse.json({ error: "archive_unavailable", live: false }, { status: 503, headers });
  }
}
