/* Rizzbot service worker — build-time precache with network-first navigation.
 * API calls are never intercepted or cached (they carry auth tokens).
 * PRECACHE_URLS and CACHE_NAME are injected by vite.config.ts at build time.
 *
 * The new worker deliberately does NOT call skipWaiting(): it waits for open
 * tabs to close before activating and pruning the previous cache, so tabs
 * still running the old shell can lazy-load their old hashed chunks.
 */
const PRECACHE_URLS = /* @precache */ ["/index.html"];
const CACHE_NAME = /* @version */ "rizzbot-dev";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(PRECACHE_URLS.map((url) => new Request(url, { cache: "reload" })))
      )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("rizzbot-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept API calls or our own service worker script.
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;
  if (request.headers.has("range")) return;

  // Navigations: network-first, fall back to the cached app shell when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put("/index.html", copy))
            );
            return response;
          }
          return caches.match("/index.html").then((cached) => cached || response);
        })
        .catch(() =>
          caches.match("/index.html").then((cached) => cached || Response.error())
        )
    );
    return;
  }

  // Same-origin static assets (JS/CSS chunks, images, icons): cache-first, then network.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy))
            );
          }
          return response;
        })
        .catch(() => caches.match(request).then((fallback) => fallback || Response.error()));
    })
  );
});
