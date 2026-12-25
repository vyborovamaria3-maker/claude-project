import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ proxy: vi.fn() }));
vi.mock("@/lib/authProxy", () => ({
  proxyJsonRequest: mocks.proxy,
  getBackendBaseUrl: () => "http://backend.fixture:8000",
}));

import { POST as login } from "../app/api/v1/auth/login-password/route";
import { POST as logout } from "../app/api/v1/auth/logout/route";
import { GET as socialGet, POST as socialPost } from "../app/api/social-intelligence/[...path]/route";
import { authHeaders, clearLegacyAuthStorage } from "./clientAuth";

const origin = "https://app.fixture";
const session = "fixture-server-session-credential";

beforeEach(() => vi.clearAllMocks());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function loginRequest(extra: Record<string, string> = {}) {
  return new Request(`${origin}/api/v1/auth/login-password`, {
    method: "POST", headers: { origin, "content-type": "application/json", ...extra },
    body: JSON.stringify({ login: "fixture_user", password: "A".repeat(32) }),
  });
}
function socialRequest(resource: string, method = "GET", extra: Record<string, string> = {}) {
  const request = new NextRequest(`${origin}/api/social-intelligence/${resource}?limit=10`, {
    method, headers: { cookie: `potapoff_access_token=${session}`, origin, ...extra },
    ...(method === "POST" ? { body: "{}" } : {}),
  });
  return { request, context: { params: Promise.resolve({ path: resource.split("/") }) } };
}

describe("browser server sessions", () => {
  it("sets a secure HttpOnly cookie without returning the credential in browser JSON", async () => {
    vi.stubEnv("NODE_ENV", "production");
    mocks.proxy.mockResolvedValue(Response.json({ access_token: session, expires_in: 3600 }));
    const response = await login(loginRequest());
    expect(await response.json()).toEqual({ authenticated: true, expires_in: 3600 });
    const cookie = response.headers.get("set-cookie");
    expect(cookie).toContain(`potapoff_access_token=${session}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=strict");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([{}, { access_token: "" }, { access_token: session, expires_in: 0 }])(
    "does not create a session from malformed success payload %j", async (payload) => {
      mocks.proxy.mockResolvedValue(Response.json(payload));
      const response = await login(loginRequest());
      expect(response.status).toBe(502);
      expect(response.headers.get("set-cookie")).toBeNull();
    },
  );

  it("preserves authentication failure and rejects foreign login/logout requests", async () => {
    mocks.proxy.mockResolvedValue(Response.json({ detail: "Invalid credentials" }, { status: 401 }));
    expect((await login(loginRequest())).status).toBe(401);
    mocks.proxy.mockClear();
    expect((await login(loginRequest({ origin: "https://foreign.fixture" }))).status).toBe(403);
    expect((await logout(loginRequest({ origin: "https://foreign.fixture" }))).status).toBe(403);
    expect(mocks.proxy).not.toHaveBeenCalled();
  });

  it("expires the server cookie on same-origin logout", async () => {
    const response = await logout(loginRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
  });

  it("recognizes the public origin behind a proxy without trusting forwarded host", async () => {
    const request = new Request("http://localhost:3000/api/v1/auth/logout", {
      method: "POST", headers: { origin, host: "app.fixture", "x-forwarded-proto": "https" },
    });
    expect((await logout(request)).status).toBe(200);
    request.headers.set("origin", "https://foreign.fixture");
    request.headers.set("x-forwarded-host", "foreign.fixture");
    expect((await logout(request)).status).toBe(403);
  });

  it("removes legacy credentials without reading them or touching preferences", () => {
    const removeItem = vi.fn();
    const getItem = vi.fn(() => { throw new Error("must not read tokens"); });
    vi.stubGlobal("window", { localStorage: { removeItem, getItem } });
    clearLegacyAuthStorage();
    expect(removeItem.mock.calls.map(([key]) => key)).toEqual([
      "potapoff.access_token", "potapoff.auth_meta", "jwt_token",
    ]);
    expect(new Headers(authHeaders({ "Content-Type": "application/json" })).has("Authorization")).toBe(false);
    expect(getItem).not.toHaveBeenCalled();
    vi.stubGlobal("window", { get localStorage() { throw new Error("storage disabled"); } });
    expect(() => clearLegacyAuthStorage()).not.toThrow();
  });
});

describe("same-origin social intelligence proxy", () => {
  it("forwards the cookie as server-only authorization and retains query/status semantics", async () => {
    const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ items: [] }));
    const { request, context } = socialRequest("telegram/channels");
    const response = await socialGet(request, context);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(session);
    const [url, options] = upstream.mock.calls[0]!;
    expect(url).toBe("http://backend.fixture:8000/api/v1/telegram/channels?limit=10");
    expect(new Headers(options?.headers).get("authorization")).toBe(`Bearer ${session}`);
    expect(options?.redirect).toBe("manual");
    expect(options?.cache).toBe("no-store");
    expect(response.headers.get("cache-control")).toContain("no-store");
    upstream.mockResolvedValue(Response.json({ detail: "Forbidden" }, { status: 403 }));
    expect((await socialGet(request, context)).status).toBe(403);
  });

  it("rejects anonymous, foreign-origin and out-of-scope requests before fetching", async () => {
    const upstream = vi.spyOn(globalThis, "fetch");
    let { request, context } = socialRequest("telegram/channels", "GET", { cookie: "" });
    expect((await socialGet(request, context)).status).toBe(401);
    ({ request, context } = socialRequest("telegram/scan", "POST", { origin: "https://foreign.fixture" }));
    expect((await socialPost(request, context)).status).toBe(403);
    ({ request, context } = socialRequest("auth/register-password", "POST"));
    expect((await socialPost(request, context)).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("does not follow redirects or disclose transport error details", async () => {
    const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, {
      status: 302, headers: { Location: "https://foreign.fixture" },
    }));
    const { request, context } = socialRequest("telegram/channels");
    expect((await socialGet(request, context)).status).toBe(503);
    upstream.mockRejectedValue(new Error(`internal failure ${session}`));
    const response = await socialGet(request, context);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(session);
  });
});
