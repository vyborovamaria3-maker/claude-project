import { NextRequest, NextResponse } from "next/server";
import { getBackendBaseUrl } from "@/lib/authProxy";

const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };

export async function GET(request: NextRequest) {
  const token = request.cookies.get("potapoff_access_token")?.value;
  if (!token) return NextResponse.json({ authenticated: false }, { headers });
  try {
    const response = await fetch(`${getBackendBaseUrl()}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 401 || response.status === 403) {
      return NextResponse.json({ authenticated: false }, { headers });
    }
    if (!response.ok) throw new Error("Session lookup unavailable");
    const user = await response.json();
    if (user?.is_active !== true || typeof user?.id !== "string" || !user.id.trim()) {
      throw new Error("Invalid session identity");
    }
    const name = [user.email, user.telegram_username, user.full_name, user.first_name]
      .find((value): value is string => typeof value === "string" && Boolean(value.trim()))?.trim();
    const wallet = typeof user.wallet_address === "string" ? user.wallet_address.trim() : "";
    const username = name || (wallet.length >= 12 ? `${wallet.slice(0, 4)}…${wallet.slice(-4)}` : "");
    if (!username || username.length > 255) throw new Error("Invalid session identity");
    return NextResponse.json({ authenticated: true, username }, { headers });
  } catch {
    return NextResponse.json({ detail: "Session service unavailable" }, { status: 503, headers });
  }
}
