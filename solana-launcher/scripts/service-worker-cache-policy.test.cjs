const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../public/sw.js"), "utf8");
const match = source.match(/const PUBLIC_API_PATHS = new Set\(\[([\s\S]*?)\]\);/);

assert.ok(match, "service worker must declare an explicit public API allowlist");
const paths = [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
assert.deepEqual(paths, [
  "/api/trending",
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
assert.match(source, /const CACHE_PREFIX = "potapoff-v6"/);
assert.doesNotMatch(source, /new workbox\.strategies\.NetworkFirst\([\s\S]*?pathname\.startsWith\("\/api\/"\)/);

// Execute actual route matchers and cache admission logic without a browser,
// network requests or a persistent cache.
async function verifyBehavior() {
  const routes = [];
  const origin = "https://example.invalid";
  const strategy = name => class {
    constructor(options) { this.name = name; this.options = options; }
  };
  vm.runInNewContext(source, {
    importScripts() {},
    self: { location: { origin }, addEventListener() {} },
    workbox: {
      setConfig() {}, core: { skipWaiting() {}, clientsClaim() {} },
      routing: { registerRoute: (match, handler) => routes.push({ match, handler }) },
      strategies: {
        NetworkOnly: strategy("network"),
        StaleWhileRevalidate: strategy("swr"),
      },
      expiration: { ExpirationPlugin: class {} },
    },
  });
  function matchRoute(pathname, options = {}) {
    const url = new URL(pathname, origin);
    const request = {
      method: "GET", mode: "cors", destination: "", cache: "default",
      headers: new Headers(), ...options,
    };
    return routes.find(route => route.match({ url, request }))?.handler;
  }
  assert.equal(matchRoute("/api/market-overview?timeframe=30d").name, "network");
  const market = matchRoute("/api/trending");
  assert.equal(market.name, "swr");
  assert.match(market.options.cacheName, /public-api$/);
  for (const pathname of ["/api/wallet", "/api/admin/users", "/api/intelligence/entities"]) {
    assert.equal(matchRoute(pathname).name, "network");
    assert.equal(matchRoute(pathname, { destination: "image" }).name, "network");
  }
  for (const cache of ["no-store", "no-cache", "reload"]) {
    assert.equal(matchRoute("/api/market-overview", { cache }).name, "network");
    assert.equal(matchRoute("/api/trending", { cache }).name, "network");
  }
  assert.equal(matchRoute("/api/trending", {
    headers: new Headers({ Authorization: "Bearer test" }),
  }).name, "network");
  assert.equal(matchRoute("/api/trending", {
    headers: new Headers({ Range: "bytes=0-9" }),
  }).name, "network");
  assert.equal(matchRoute("/dashboard", { mode: "navigate" }).name, "network");
  assert.match(matchRoute("/_next/static/app.js", { destination: "script" }).options.cacheName, /static$/);
  assert.equal(matchRoute("https://outside.invalid/api/trending"), undefined);
  const admit = market.options.plugins[0].cacheWillUpdate;
  function response(policy, status = 200, source = "sqlite") {
    return new Response("{}", {
      status, headers: { "Cache-Control": policy, "X-Data-Source": source },
    });
  }
  const good = response("public, max-age=30");
  assert.equal(await admit({ response: good }), good);
  for (const bad of [
    response("private"), response("public, no-store"), response("public, no-cache"),
    response(""), response("public", 503), response("public", 200, "fallback"),
  ]) {
    assert.equal(await admit({ response: bad }), null);
  }
  console.log("service-worker API cache policy: OK (source and behavior)");
}

verifyBehavior().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
