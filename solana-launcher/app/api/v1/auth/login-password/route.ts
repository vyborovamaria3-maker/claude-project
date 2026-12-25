import { NextResponse } from "next/server";
import { proxyJsonRequest } from "@/lib/authProxy";
import { rejectCrossOriginBrowserRequest } from "@/lib/browserOrigin";

const SESSION_COOKIE = "potapoff_access_token";

export async function POST(request: Request) {
  const originError = rejectCrossOriginBrowserRequest(request);
  if (originError) return originError;
  const upstream = await proxyJsonRequest(request, "/api/v1/auth/login-password");
  const text = await upstream.text();
  const failure = new NextResponse(text, {
    status: upstream.status,
    headers: {
      "Content-Type": upstream.headers.get("content-type") || "application/json",
      "Cache-Control": "no-store",
    },
  });

  if (!upstream.ok) return failure;

  try {
    const payload = JSON.parse(text) as { access_token?: string; expires_in?: number };
    if (typeof payload.access_token === "string" && payload.access_token.trim()) {
      const maxAge = Number.isFinite(payload.expires_in)
        ? Math.floor(Math.min(Number(payload.expires_in), 24 * 60 * 60))
        : 24 * 60 * 60;
      if (maxAge <= 0) throw new Error("Expired authentication response");
      const response = NextResponse.json({ authenticated: true, expires_in: maxAge }, {
        headers: { "Cache-Control": "no-store" },
      });
      response.cookies.set(SESSION_COOKIE, payload.access_token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "strict",
        path: "/",
        maxAge,
      });
      return response;
    }
  } catch {
    // Never claim a successful browser session without a usable server cookie.
  }

  return NextResponse.json({ detail: "Invalid authentication response" }, {
    status: 502, headers: { "Cache-Control": "no-store" },
  });
}
