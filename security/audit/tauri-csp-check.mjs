#!/usr/bin/env node

import fs from "node:fs";
import assert from "node:assert/strict";

const configPath = new URL("../../cockpit-tools/src-tauri/tauri.conf.json", import.meta.url);
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const csp = config.app?.security?.csp;

assert.ok(csp && typeof csp === "object", "Tauri CSP must be explicitly configured");
const directive = (name) => String(csp[name] ?? "").split(/\s+/).filter(Boolean);
const has = (name, value) => assert.ok(directive(name).includes(value), `CSP ${name} must include ${value}`);

has("default-src", "'self'");
has("script-src", "'self'");
assert.ok(!directive("script-src").includes("'unsafe-inline'"), "script-src must not allow unsafe-inline");
assert.ok(!directive("script-src").includes("'unsafe-eval'"), "script-src must not allow unsafe-eval");
has("connect-src", "ipc:");
has("connect-src", "http://ipc.localhost");
has("connect-src", "http:");
has("connect-src", "https:");
has("connect-src", "ws:");
has("connect-src", "wss:");
has("style-src", "https://fonts.googleapis.com");
has("font-src", "https://fonts.gstatic.com");
has("object-src", "'none'");
has("frame-ancestors", "'none'");
has("base-uri", "'self'");

console.log("TAURI_CSP_OK restrictive webview policy is configured");
