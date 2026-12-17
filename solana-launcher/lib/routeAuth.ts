import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getBackendBaseUrl } from "@/lib/authProxy";

const REQUIRE_AUTH = process.env.NODE_ENV === "production";
const SESSION_COOKIE = "potapoff_access_token";
// Cache only successful decisions; revocation can take effect within at most three seconds.
const AUTH_CACHE_TTL_MS = 3_000;
const AUTH_CACHE_MAX_ENTRIES = 512;
const positiveAuthCache = new Map<string, number>();
const authChecksInFlight = new Map<string, Promise<number>>();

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

async function checkAccess(authHeader: string): Promise<number> {
  const tokenKey = createHash("sha256").update(authHeader).digest("hex");
  const cachedUntil = positiveAuthCache.get(tokenKey);
  if (cachedUntil && cachedUntil > Date.now()) return 200;
  if (cachedUntil) positiveAuthCache.delete(tokenKey);

  const pending = authChecksInFlight.get(tokenKey);
  if (pending) return pending;

  const check = (async () => {
    try {
      const response = await fetch(`${getBackendBaseUrl()}/api/v1/users/access`, {
        headers: { Authorization: authHeader },
        cache: "no-store",
        signal: AbortSignal.timeout(4_000),
      });

      if (response.ok) {
        positiveAuthCache.set(tokenKey, Date.now() + AUTH_CACHE_TTL_MS);
        if (positiveAuthCache.size > AUTH_CACHE_MAX_ENTRIES) {
          const now = Date.now();
          for (const [key, expiresAt] of positiveAuthCache) {
            if (expiresAt <= now) positiveAuthCache.delete(key);
          }
          while (positiveAuthCache.size > AUTH_CACHE_MAX_ENTRIES) {
            const oldestKey = positiveAuthCache.keys().next().value;
            if (oldestKey === undefined) break;
            positiveAuthCache.delete(oldestKey);
          }
        }
      }
      return response.ok ? 200 : response.status;
    } catch {
      return 503;
    }
  })().finally(() => {
    authChecksInFlight.delete(tokenKey);
  });

  authChecksInFlight.set(tokenKey, check);
  return check;
}

export async function requireProdAuth(req: NextRequest) {
  if (!REQUIRE_AUTH) return null;

  const authHeader = authorizationFor(req);
  if (!authHeader) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const status = await checkAccess(authHeader);
  if (status === 403) {
    return NextResponse.json({ error: "Active subscription required" }, { status: 403 });
  }
  if (status === 503) {
    return NextResponse.json({ error: "Authentication service unavailable" }, { status: 503 });
  }
  if (status !== 200) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return null;
}
