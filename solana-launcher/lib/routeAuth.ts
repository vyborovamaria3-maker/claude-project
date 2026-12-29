import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getBackendBaseUrl } from "@/lib/authProxy";

const REQUIRE_AUTH = process.env.NODE_ENV === "production";
const SESSION_COOKIE = "potapoff_access_token";

function authorizationFor(request: NextRequest): string | null {
  const header = request.headers.get("authorization");
  if (header?.startsWith("Bearer ")) return header;

  const sessionToken = request.cookies.get(SESSION_COOKIE)?.value;
  return sessionToken ? `Bearer ${sessionToken}` : null;
}

/**
 * Machine-to-machine authentication for the single internal X collection
 * route. The caller is still subject to proxy rate limits. Never expose this
 * key through NEXT_PUBLIC_* configuration.
 */
export function hasValidInternalServiceKey(request: NextRequest): boolean {
  const expected = process.env.INTERNAL_SERVICE_API_KEY?.trim();
  const provided = request.headers.get("x-internal-service-key")?.trim();
  if (!expected || !provided) return false;

  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");
  return expectedBytes.length === providedBytes.length
    && timingSafeEqual(expectedBytes, providedBytes);
}

export async function requireProdAuth(req: NextRequest, alwaysCheckSubscription = false) {
  if (!REQUIRE_AUTH && !alwaysCheckSubscription) return null;

  const authHeader = authorizationFor(req);
  if (!authHeader) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const response = await fetch(`${getBackendBaseUrl()}/api/v1/users/access`, {
      headers: { Authorization: authHeader },
      cache: "no-store",
      ...(alwaysCheckSubscription ? { signal: AbortSignal.timeout(2500), redirect: "error" as const } : {}),
    });

    if (response.status === 403) {
      return NextResponse.json({ error: "Active subscription required" }, { status: 403 });
    }
    if (alwaysCheckSubscription && response.status >= 500) {
      return NextResponse.json({ error: "Authentication service unavailable" }, { status: 503 });
    }
    if (!response.ok) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (alwaysCheckSubscription) {
      // The canonical /users/access contract is {"active":true}. A proxy landing
      // page or an arbitrary 2xx upstream response must never grant access.
      if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
        throw new Error("invalid access probe");
      }
      const access: unknown = await response.json();
      const active = typeof access === "object" && access !== null && "active" in access ? access.active : undefined;
      if (active === false) return NextResponse.json({ error: "Active subscription required" }, { status: 403 });
      if (active !== true) throw new Error("missing access decision");
    }
  } catch {
    return NextResponse.json({ error: "Authentication service unavailable" }, { status: 503 });
  }

  return null;
}
