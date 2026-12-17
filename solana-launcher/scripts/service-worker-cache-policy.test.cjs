const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../public/sw.js"), "utf8");
const match = source.match(/const PUBLIC_API_PATHS = new Set\(\[([\s\S]*?)\]\);/);

assert.ok(match, "service worker must declare an explicit public API allowlist");
const paths = [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
assert.deepEqual(paths, [
  "/api/trending",
  "/api/market-overview",
  "/api/x-analysis/trends",
]);
assert.match(source, /new workbox\.strategies\.StaleWhileRevalidate\(/);
assert.match(source, /cacheWillUpdate: async \(\{ response \}\)/);
assert.match(source, /X-Data-Source.*fallback/);
assert.match(source, /response\.status === 200/);
assert.match(source, /private\|no-store\|no-cache/);
assert.match(source, /!request\.headers\.has\("Authorization"\)/);
assert.match(source, /maxAgeSeconds: 60/);
assert.match(source, /new workbox\.strategies\.NetworkOnly\(\)/);
assert.match(source, /const CACHE_PREFIX = "potapoff-v4"/);
assert.doesNotMatch(source, /new workbox\.strategies\.NetworkFirst\([\s\S]*?pathname\.startsWith\("\/api\/"\)/);

console.log("service-worker API cache policy: OK");
