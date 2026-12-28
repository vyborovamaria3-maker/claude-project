import { afterEach, describe, expect, it, vi } from "vitest";
import { redeem, capability } from "../lib/local-site-handoff";
import { consumeTestHandoff } from "../lib/test-handoff-client";
import { sessionDisplay } from "../lib/session-display";
afterEach(() => vi.restoreAllMocks());
const origin = "https://localhost:28443";
const code = Buffer.alloc(32, 13).toString("base64url");
const mainKey = "fixture-main-" + ("x".repeat(40));
const env = { POTAPOFF_LOCAL_SITE_TEST_HANDOFF: "1", POTAPOFF_LOCAL_SITE_TEST_HANDOFF_ORIGIN: origin,
    POTAPOFF_LOCAL_SITE_TEST_HANDOFF_KEY: mainKey, POTAPOFF_LOCAL_SITE_TEST_HANDOFF_BACKEND_URL: "http://127.0.0.1:18000" };
function makeRequest(body, base = origin, headers = {}) {
    return new Request(base + "/test", { method: "POST", headers: { "Content-Type": "application/json", "Origin": base,
            "Sec-Fetch-Site": "same-origin", ...headers }, body: JSON.stringify(body) });
}
const json = (body, status = 200) => Response.json(body, { status });
function token(exp) { return ["e30", Buffer.from(JSON.stringify({ exp })).toString("base64url"), "fixture"].join("."); }
describe("MAIN BFF", () => {
    it("only exact flag, origin, canonical code and body", async () => {
        const f = vi.fn();
        expect((await redeem(makeRequest({ code }), {}, f)).status).toBe(404);
        expect((await redeem(makeRequest({ code }, "https://other.invalid"), env, f)).status).toBe(403);
        expect((await redeem(makeRequest({ code }, origin, { "Sec-Fetch-Site": "cross-site" }), env, f)).status).toBe(403);
        for (const bad of [{ code: "a".repeat(43) }, { code, access_token: "fake" }, { code, redirect: "https://other.invalid" }]) {
            expect((await redeem(makeRequest(bad), env, f)).status).toBe(422);
        }
        expect(f).not.toHaveBeenCalled();
    });
    it("issues only controlled cookie, expiry capped by JWT absolute exp", async () => {
        const exp = Math.floor(Date.now() / 1000) + 37, jwt = token(exp);
        const f = vi.fn().mockResolvedValue(json({ access_token: jwt, token_type: "bearer", expires_in: 3600 }));
        const r = await redeem(makeRequest({ code }), env, f);
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ authenticated: true });
        const cookie = r.headers.get("set-cookie") || "";
        expect(cookie).toContain("potapoff_access_token=" + jwt);
        expect(cookie.toLowerCase()).toContain("httponly");
        expect(cookie.toLowerCase()).toContain("secure");
        expect(cookie.toLowerCase()).toContain("samesite=strict");
        expect(cookie.toLowerCase()).not.toContain("max-age=");
        const absolute = Date.parse(/Expires=([^;]+)/i.exec(cookie)?.[1] || "");
        expect(absolute).toBeGreaterThan(Date.now());
        expect(absolute).toBeLessThanOrEqual(exp * 1000);
        expect(f).toHaveBeenCalledWith("http://127.0.0.1:18000/api/v1/auth/local-test-handoff/redeem", expect.objectContaining({ redirect: "error", cache: "no-store", headers: expect.objectContaining({
                Origin: origin, "Sec-Fetch-Site": "same-origin", "X-Potapoff-Test-Handoff-Key": mainKey
            }), body: JSON.stringify({ code }) }));
    });
    it("expired token or lost upstream never returns a cookie", async () => {
        const f = vi.fn().mockResolvedValueOnce(json({ access_token: token(Math.floor(Date.now() / 1000) - 1), token_type: "bearer", expires_in: 80 }))
            .mockResolvedValueOnce(json({ secret: "must not be returned" }, 503));
        for (let i = 0; i < 2; i++) {
            const r = await redeem(makeRequest({ code }), env, f);
            expect(r.ok).toBe(false);
            expect(r.headers.get("set-cookie")).toBeNull();
            expect(await r.text()).not.toContain("must not");
        }
    });
    it("receiver capability uses exact private backend or fails closed", async () => {
        const f = vi.fn().mockResolvedValue(json({ enabled: true }));
        expect(await (await capability({}, f)).json()).toEqual({ enabled: false });
        expect(await (await capability(env, f)).json()).toEqual({ enabled: true });
        expect(f).toHaveBeenCalledWith("http://127.0.0.1:18000/api/v1/auth/local-test-handoff/capability", expect.objectContaining({ cache: "no-store", redirect: "error" }));
    });
});
describe("browser fragment receiver", () => {
    function fake(hash, ok, search = "") {
        const events = [];
        const loc = { hash, search, origin, replace: (path) => events.push("redirect:" + path) };
        const browser = { location: loc, history: { replaceState: (_a, _b, path) => {
                    events.push("clear:" + path);
                    loc.hash = "";
                    loc.search = "";
                } }, fetch: vi.fn(async (url, opts) => {
                expect(loc.hash).toBe("");
                expect(loc.search).toBe("");
                events.push("fetch:" + url);
                expect(opts.body).toBe(JSON.stringify({ code }));
                return json({ authenticated: ok }, ok ? 200 : 401);
            }) };
        return { events, browser };
    }
    it("clear before fetch and only canonical redirect", async () => {
        const { events, browser } = fake("#code=" + code, true);
        await consumeTestHandoff(browser, true);
        expect(events).toEqual(["clear:/auth/test-handoff", "fetch:/api/auth/local-test-handoff/redeem", "redirect:/dashboard"]);
    });
    it("invalid query, disabled feature, malformed fragment and rejected token go to manual /auth", async () => {
        for (const [hash, enabled, query] of [["#code=" + code, false, ""], ["#code=" + code, true, "?redirect=https://other.invalid"], ["#unknown", true, ""]]) {
            const { events, browser } = fake(hash, true, query);
            await consumeTestHandoff(browser, enabled);
            expect(events).toEqual(["clear:/auth/test-handoff", "redirect:/auth"]);
        }
        const { events, browser } = fake("#code=" + code, false);
        await consumeTestHandoff(browser, true);
        expect(events.at(-1)).toBe("redirect:/auth");
    });
});
describe("session display BFF", () => {
    it("cookie-only, actual minimal display, no bearer token or private fields", async () => {
        const fake = { cookies: { get: () => ({ value: "fixture.token" }) } };
        const f = vi.fn().mockResolvedValueOnce(json({ display: "test_demo_42" })).mockResolvedValueOnce(json({ display: "test", wallet: "private" }));
        const r = await sessionDisplay(fake, { BACKEND_URL: "http://127.0.0.1:18000" }, f);
        expect(await r.json()).toEqual({ display: "test_demo_42" });
        expect(r.headers.get("cache-control")).toContain("no-store");
        expect(f).toHaveBeenCalledWith("http://127.0.0.1:18000/api/v1/users/session-display", expect.objectContaining({ headers: { Authorization: "Bearer fixture.token" } }));
        expect(await (await sessionDisplay(fake, { BACKEND_URL: "http://127.0.0.1:18000" }, f)).json()).toEqual({ display: null });
    });
    it("missing cookie, expired session or missing backend returns neutral display", async () => {
        const f = vi.fn().mockResolvedValue(json({ detail: "expired" }, 401));
        const missing = { cookies: { get: () => undefined } };
        const present = { cookies: { get: () => ({ value: "fixture.token" }) } };
        expect((await sessionDisplay(missing, {}, f)).status).toBe(401);
        expect((await sessionDisplay(present, {}, f)).status).toBe(503);
        expect(f).not.toHaveBeenCalled();
        const r = await sessionDisplay(present, { BACKEND_URL: "http://127.0.0.1:18000" }, f);
        expect(r.status).toBe(401);
        expect(await r.json()).toEqual({ display: null });
    });
});
