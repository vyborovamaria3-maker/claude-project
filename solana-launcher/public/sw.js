/* eslint-disable no-undef */
importScripts("https://storage.googleapis.com/workbox-cdn/releases/7.1.0/workbox-sw.js");

const CACHE_PREFIX = "potapoff-v6";
const STATIC_CACHE = `${CACHE_PREFIX}-static`;
const PUBLIC_API_CACHE = `${CACHE_PREFIX}-public-api`;
const ACTIVE_CACHES = new Set([STATIC_CACHE, PUBLIC_API_CACHE]);

// Only these endpoints return shared, non-user-specific market data.
// Market overview is deliberately network-only here: its quote can expire
// before the generic stale-while-revalidate cache does.
// Authenticated, admin, account, wallet and intelligence APIs stay NetworkOnly.
const PUBLIC_API_PATHS = new Set([
  "/api/trending",
  "/api/x-analysis/trends",
]);

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(
        names
          .filter((name) => name.startsWith("potapoff-") && !ACTIVE_CACHES.has(name))
          .map((name) => caches.delete(name)),
      ),
    ),
  );
});

if (workbox) {
  workbox.setConfig({ debug: false });
  workbox.core.skipWaiting();
  workbox.core.clientsClaim();

  // App Router navigation must always resolve against the currently deployed
  // frontend. Caching HTML/RSC responses here can keep users on an old build
  // after deployment and produce mixed old/new Next.js chunks.
  workbox.routing.registerRoute(
    ({ request, url }) => request.mode === "navigate" && url.origin === self.location.origin,
    new workbox.strategies.NetworkOnly(),
  );

  // Next.js static assets are content-hashed, so stale-while-revalidate is safe.
  // The versioned cache name also guarantees a clean slate after this fix.
  workbox.routing.registerRoute(
    ({ request, url }) =>
      url.origin === self.location.origin &&
      !url.pathname.startsWith("/api/") &&
      ["style", "script", "worker", "font", "image"].includes(request.destination),
    new workbox.strategies.StaleWhileRevalidate({
      cacheName: STATIC_CACHE,
      plugins: [
        new workbox.expiration.ExpirationPlugin({
          maxEntries: 160,
          maxAgeSeconds: 24 * 60 * 60,
          purgeOnQuotaError: true,
        }),
      ],
    }),
  );

  // Public market data is served stale immediately and refreshed in the
  // background. This avoids making a tab wait on a slow upstream provider.
  workbox.routing.registerRoute(
    ({ url, request }) =>
      request.method === "GET" &&
      url.origin === self.location.origin &&
      PUBLIC_API_PATHS.has(url.pathname) &&
      !request.headers.has("Authorization") &&
      !request.headers.has("Range") &&
      !["no-store", "no-cache", "reload"].includes(request.cache),
    new workbox.strategies.StaleWhileRevalidate({
      cacheName: PUBLIC_API_CACHE,
      plugins: [
        {
          // Never persist synthetic fallback metrics as if they were fresh market data.
          cacheWillUpdate: async ({ response }) => {
            const policy = response.headers.get("Cache-Control") ?? "";
            return response.status === 200 &&
              /(?:^|,)\s*public\s*(?:,|$)/i.test(policy) &&
              !/(?:^|,)\s*(?:private|no-store|no-cache)\b/i.test(policy) &&
              response.headers.get("X-Data-Source") !== "fallback"
              ? response : null;
          },
        },
        new workbox.expiration.ExpirationPlugin({
          maxEntries: 40,
          maxAgeSeconds: 60,
          purgeOnQuotaError: true,
        }),
      ],
    }),
  );

  // Never persist arbitrary API GET responses in the shared service-worker
  // cache: many routes are authenticated or can return account-specific data.
  workbox.routing.registerRoute(
    ({ url, request }) =>
      request.method === "GET" &&
      url.origin === self.location.origin &&
      url.pathname.startsWith("/api/"),
    new workbox.strategies.NetworkOnly(),
  );
}
