import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { useSessionDisplay } from "../lib/useSessionDisplay";
const previous = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
afterEach(() => {
    vi.unstubAllGlobals();
    if (previous.window !== undefined)
        globalThis.window = previous.window;
    if (previous.document !== undefined)
        globalThis.document = previous.document;
    globalThis.fetch = previous.fetch;
});
describe("actual session-display hook", () => {
    it("neutral by default, fresh on focus/route, no stale result after auth switch/logout", async () => {
        const dom = new JSDOM('<div id="mount"></div>', { url: "https://localhost:28443/dashboard", pretendToBeVisual: true });
        vi.stubGlobal("window", dom.window);
        vi.stubGlobal("document", dom.window.document);
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        const pending = [];
        const upstream = vi.fn(() => new Promise(resolve => pending.push(resolve)));
        vi.stubGlobal("fetch", upstream);
        const mounted = dom.window.document.getElementById("mount");
        const root = createRoot(mounted);
        function User({ path, disabled = false }) {
            return createElement("span", {}, useSessionDisplay(path, disabled) || "Account");
        }
        const show = (path, disabled = false) => act(async () => root.render(createElement(User, { path, disabled })));
        const resolve = async (i, v, status = 200) => act(async () => {
            pending[i](Response.json({ display: v }, { status }));
            await Promise.resolve();
        });
        try {
            await show("/dashboard");
            expect(mounted.textContent).toBe("Account");
            expect(pending.length).toBe(1);
            await resolve(0, "actual_demo");
            expect(mounted.textContent).toBe("actual_demo");
            await act(async () => dom.window.dispatchEvent(new dom.window.Event("focus")));
            expect(mounted.textContent).toBe("Account");
            expect(pending.length).toBe(2);
            await show("/trade");
            expect(mounted.textContent).toBe("Account");
            expect(pending.length).toBe(3);
            await resolve(1, "previous_account");
            expect(mounted.textContent).toBe("Account");
            await resolve(2, "new_account");
            expect(mounted.textContent).toBe("new_account");
            await show("/trade", true);
            expect(mounted.textContent).toBe("Account");
            expect(pending.length).toBe(3);
        }
        finally {
            await act(async () => root.unmount());
            dom.window.close();
        }
    });
});
