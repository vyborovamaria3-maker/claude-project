#!/usr/bin/env node

import fs from "node:fs";
import assert from "node:assert/strict";

const readConfig = (name) => JSON.parse(fs.readFileSync(
  new URL(`../../cockpit-tools/src-tauri/${name}`, import.meta.url), "utf8",
));
const config = readConfig("tauri.conf.json");
const csp = config.app?.security?.csp;
assert.ok(csp && typeof csp === "object" && !Array.isArray(csp),
  "Tauri CSP must be explicitly configured");

// Require exact source sets: merely containing 'self' or 'none' does not
// prevent a future wildcard, remote script source or unsafe keyword.
const expected = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "'wasm-unsafe-eval'"],
  "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
  "img-src": ["'self'", "asset:", "http://asset.localhost", "data:", "blob:", "https:"],
  "font-src": ["'self'", "data:", "https://fonts.gstatic.com"],
  "media-src": ["'self'", "blob:", "data:", "https:"],
  // Custom provider endpoints and local services intentionally remain supported.
  "connect-src": ["'self'", "ipc:", "http://ipc.localhost", "http:", "https:", "ws:", "wss:"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
};
assert.deepEqual(Object.keys(csp).sort(), Object.keys(expected).sort(),
  "Unexpected CSP directive; review the security policy explicitly");
for (const [name, sources] of Object.entries(expected)) {
  assert.equal(typeof csp[name], "string", `CSP ${name} must be a string`);
  assert.deepEqual(csp[name].trim().split(/\s+/).sort(), [...sources].sort(),
    `CSP ${name} differs from the reviewed policy`);
}

// The development overlay must inherit the reviewed security configuration.
const dev = readConfig("tauri.dev.conf.json");
assert.equal(dev.app?.security, undefined,
  "Tauri development overlay must not override the reviewed security policy");
assert.ok(config.app.security.dangerousDisableAssetCspModification === undefined ||
  config.app.security.dangerousDisableAssetCspModification === false,
  "Tauri asset CSP modification must not be disabled, even for individual directives");
assert.equal(config.app.security.devCsp, undefined,
  "Separate development CSP requires explicit security review");

console.log("TAURI_CSP_OK restrictive webview policy and development inheritance are configured");
