import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ proxy: vi.fn() }));
vi.mock("@/lib/authProxy", () => ({
  proxyJsonRequest: mocks.proxy,
  getBackendBaseUrl: () => "http://backend.fixture:8000",
}));

import { POST as login } from "../app/api/v1/auth/login-password/route";
import { POST as logout } from "../app/api/v1/auth/logout/route";
import { GET as getSession } from "../app/api/auth/session/route";
import { GET as socialGet, POST as socialPost } from "../app/api/social-intelligence/[...path]/route";
import { authHeaders, clearLegacyAuthStorage, fetchCurrentUser } from "./clientAuth";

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

describe("workspace session identity", () => {
  const request = () => new NextRequest(`${origin}/api/auth/session`, {
    headers: { cookie: `potapoff_access_token=${session}` },
  });
  const active = { is_active: true, id: "fixture-user-id" };

  it("ignores browser bearer headers and does not query upstream without a cookie", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
    const response = await getSession(new NextRequest(`${origin}/api/auth/session`, {
      headers: { authorization: `Bearer ${session}` },
    }));
    expect(await response.json()).toEqual({ authenticated: false });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [{ email: "fixture_user" }, "fixture_user"],
    [{ telegram_username: "fixture_tg" }, "fixture_tg"],
    [{ first_name: " Алекс " }, "Алекс"],
    [{ wallet_address: "3333444455556666" }, "3333…6666"],
  ] as const)("returns only the display name for %j", async (fields, username) => {
    const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ ...active, ...fields, telegram_id: "123", access_token: session }),
    );
    const response = await getSession(request());
    expect(await response.json()).toEqual({ authenticated: true, username });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toContain("Cookie");
    expect(upstream).toHaveBeenCalledWith("http://backend.fixture:8000/api/v1/users/me", expect.objectContaining({
      headers: { Authorization: `Bearer ${session}` }, redirect: "error", cache: "no-store",
    }));
  });

  it.each([401, 403])("handles rejected sessions (%i) without returning server details", async (status) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ detail: session }, { status }));
    expect(await (await getSession(request())).json()).toEqual({ authenticated: false });
  });

  it("distinguishes malformed identities and backend failures from anonymous sessions", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ ...active, id: "", email: "bad" }))
      .mockResolvedValueOnce(Response.json({ ...active, is_active: false, email: "bad" }))
      .mockResolvedValueOnce(Response.json(active))
      .mockResolvedValueOnce(Response.json({ detail: session }, { status: 500 }))
      .mockRejectedValueOnce(new Error(session));
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await getSession(request());
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({ detail: "Session service unavailable" });
    }
  });

  it("accepts only validated browser session payloads", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ authenticated: true, username: "fixture_user", private: session }))
      .mockResolvedValueOnce(Response.json({ authenticated: false }))
      .mockResolvedValueOnce(Response.json({ authenticated: true }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(fetchCurrentUser()).resolves.toEqual({ username: "fixture_user" });
    await expect(fetchCurrentUser()).resolves.toBeNull();
    await expect(fetchCurrentUser()).rejects.toThrow("Invalid session response");
    await expect(fetchCurrentUser()).rejects.toThrow("Session unavailable");
  });
});

describe("same-origin social intelligence proxy", () => {
  function streamedPost(stream: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) {
    const init = {
      method: "POST",
      headers: { origin, cookie: `potapoff_access_token=${session}`, ...headers },
      body: stream, duplex: "half" as const,
    };
    const request = new NextRequest(`${origin}/api/social-intelligence/telegram/scan`, init);
    return { request, context: { params: Promise.resolve({ path: ["telegram", "scan"] }) } };
  }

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

  const uploadHeaders: Record<string, string>[] = [{}, { "content-length": "2" }];
  it.each(uploadHeaders)(
    "stops an oversized stream without draining it or contacting the backend (%j)", async (headers) => {
      const upstream = vi.spyOn(globalThis, "fetch");
      const cancel = vi.fn();
      let chunksRead = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksRead++;
          if (chunksRead > 2) throw new Error("An oversized upload must not be drained");
          controller.enqueue(new Uint8Array(32_001));
        },
        cancel,
      }, { highWaterMark: 0 });
      const { request, context } = streamedPost(stream, headers);
      const response = await socialPost(request, context);
      expect(response.status).toBe(413);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(chunksRead).toBe(2);
      expect(cancel).toHaveBeenCalledOnce();
      expect(upstream).not.toHaveBeenCalled();
    },
  );

  it("rejects an oversized declared length before reading any chunks", async () => {
    const upstream = vi.spyOn(globalThis, "fetch");
    const pull = vi.fn();
    const cancel = vi.fn();
    const { request, context } = streamedPost(new ReadableStream<Uint8Array>({ pull, cancel }, {
      highWaterMark: 0,
    }), { "content-length": "64001" });
    expect((await socialPost(request, context)).status).toBe(413);
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("preserves split UTF-8 at the exact byte limit", async () => {
    const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true }));
    const json = JSON.stringify({ message: "€".repeat(21_000) });
    const body = json + " ".repeat(64_000 - Buffer.byteLength(json));
    const encoded = new TextEncoder().encode(body);
    const split = encoded.indexOf(0xe2) + 1;
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(encoded.slice(0, split));
      controller.enqueue(encoded.slice(split));
      controller.close();
    } });
    const { request, context } = streamedPost(stream);
    expect((await socialPost(request, context)).status).toBe(200);
    expect(upstream.mock.calls[0]![1]?.body).toBe(body);
  });

  it("rejects interrupted uploads without disclosing stream errors", async () => {
    const upstream = vi.spyOn(globalThis, "fetch");
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.error(new Error(`private transport detail ${session}`));
    } });
    const { request, context } = streamedPost(stream);
    const response = await socialPost(request, context);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(session);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(upstream).not.toHaveBeenCalled();
  });
});
