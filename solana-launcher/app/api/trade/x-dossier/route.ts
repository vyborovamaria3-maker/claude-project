import { NextRequest } from "next/server";
import { requireProdAuth } from "@/lib/routeAuth";
import { getBackendBaseUrl } from "@/lib/authProxy";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";
import { xDossierRequest } from "@/lib/trade/x-dossier-request";

import { normalizeXDossier } from "@/lib/trade/x-dossier-view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return xDossierRequest(req, {
    normalize: normalizeXDossier,
    authorize: () => requireProdAuth(req, true),
    allow: () => checkRateLimit("x-dossier:" + getClientIp(req), 6, 60).success,
    read: async (mint) => {
      // Use exactly the canonical backend selected for the subscription probe.
      // No forwarded broad cookies/internal service key, upstream fallback, or redirect.
      const base = new URL(getBackendBaseUrl());
      if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
        throw Error("invalid_backend_base");
      }
      const header = req.headers.get("authorization");
      const session = req.cookies.get("potapoff_access_token")?.value;
      const auth = header?.startsWith("Bearer ") ? header : session ? `Bearer ${session}` : null;
      if (!auth) return Response.json({ error: "Unauthorized" }, { status: 401 });
      const endpoint = base.href.replace(/\/$/, "") + "/api/v1/social/x/token/" + encodeURIComponent(mint) + "/dossier";
      return fetch(endpoint, {
        method: "GET", headers: { Accept: "application/json", Authorization: auth },
        cache: "no-store", redirect: "error", signal: AbortSignal.any([req.signal, AbortSignal.timeout(8500)]),
      });
    },
  });
}


