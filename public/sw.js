/* Rizzbot service worker — build-time precache, network-first app shell, versioned static cache.
 * API calls are never intercepted or cached (they carry auth tokens).
 * PRECACHE_URLS and CACHE_NAME are injected by vite.config.ts at build time.
 *
 * Reliability rules learned from real deploys:
 * - Fetch the app shell from "/" (never "/index.html", which Pages 308-redirects)
 *   and strip the redirected flag before caching or returning it to a navigation.
 * - Precache only the shell during install so a deploy never competes with the
 *   first screen for bandwidth/CPU; the page asks the active worker to fill in
 *   the remaining route chunks after it becomes idle.
 * - Keep the current cache plus up to two previous generations so tabs that stayed
 *   open/frozen across a deploy can still lazy-load their hashed chunks.
 * - Never cache or return the Pages SPA HTML fallback for a missing asset path.
 */
const PRECACHE_URLS = /* @precache */ ["/"];
const CACHE_NAME = /* @version */ "rizzbot-dev";
const META_CACHE = "rizzbot-meta";
const META_REQUEST = new URL("/__rizzbot_cache_times__", self.location.origin).href;
const STATIC_ASSET_PATH = /\.(?:js|mjs|css|map|json|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|otf|txt|xml|webmanifest|wasm)$/i;

/** Strip the redirected flag so Chrome never rejects a cached/navigation response. */
function cleanResponse(response) {
  if (!response || !response.redirected) return response;
  const headers = new Headers(response.headers);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function offlineFallback() {
  return new Response(
    "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Rizzbot</title><body style='margin:0;min-height:100vh;display:grid;place-items:center;background:#F5EFE6;color:#1A1208;font-family:system-ui,sans-serif'><div style='text-align:center;padding:24px'><p style='margin:0 0 12px;font-weight:600'>You’re offline</p><button onclick='location.reload()' style='height:38px;padding:0 16px;border-radius:10px;border:none;background:#A8401C;color:#fff;font-weight:600;cursor:pointer'>Reload</button></div></body>",
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
  );
}

async function readCacheTimes() {
  try {
    const meta = await caches.open(META_CACHE);
    const response = await meta.match(META_REQUEST);
    if (!response) return {};
    const data = await response.json();
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

async function writeCacheTimes(times) {
  try {
    const meta = await caches.open(META_CACHE);
    await meta.put(
      META_REQUEST,
      new Response(JSON.stringify(times), { headers: { "Content-Type": "application/json" } })
    );
  } catch {
    /* Metadata is an optimization; best effort only. */
  }
}

function isStaticAssetPath(pathname) {
  if (pathname.startsWith("/assets/")) return true;
  return pathname !== "/" && STATIC_ASSET_PATH.test(pathname);
}

function isHtmlResponse(response) {
  return (response.headers.get("content-type") || "").toLowerCase().includes("text/html");
}

async function matchInCurrentCache(request) {
  try {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(request);
  } catch {
    return undefined;
  }
}

async function matchInOlderCaches(request, accept = () => true) {
  let names = [];
  try {
    names = (await caches.keys()).filter(
      (key) => key.startsWith("rizzbot-") && key !== CACHE_NAME && key !== META_CACHE
    );
  } catch {
    return undefined;
  }
  if (!names.length) return undefined;
  const times = await readCacheTimes();
  names.sort((a, b) => (times[b] || 0) - (times[a] || 0));
  for (const name of names) {
    try {
      const cache = await caches.open(name);
      const hit = await cache.match(request);
      if (hit && accept(hit)) return hit;
    } catch {
      /* Keep looking in the other retained generation. */
    }
  }
  return undefined;
}

/** Current cache first, then retained older generations (used for the app shell). */
async function matchCached(request, { includeOlder = true } = {}) {
  const current = await matchInCurrentCache(request);
  if (current) return current;
  return includeOlder ? matchInOlderCaches(request) : undefined;
}

/** Hashed chunks may still be referenced by a tab from an earlier deploy; unhashed public files must be fresh. */
async function matchAsset(request) {
  const usable = (response) => !isHtmlResponse(response);
  const current = await matchInCurrentCache(request);
  if (current && usable(current)) return current;
  let pathname = "";
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return undefined;
  }
  if (!pathname.startsWith("/assets/")) return undefined;
  return matchInOlderCaches(request, usable);
}

async function handleNavigation() {
  try {
    // Always fetch the canonical root shell: Pages redirects /index.html to /, and
    // any route serves the same shell with status 200 from "/".
    const response = await fetch(new Request("/", { cache: "no-store" }));
    if (response.ok && isHtmlResponse(response)) {
      const cleaned = cleanResponse(response);
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put("/", cleaned.clone());
      } catch {
        /* Serving the fresh shell still works if storage is unavailable. */
      }
      return cleaned;
    }
  } catch {
    /* Offline or network error: fall back to the cached shell. */
  }
  const cached = await matchCached("/");
  if (cached) return cleanResponse(cached);
  return offlineFallback();
}

async function handleAsset(request) {
  const url = new URL(request.url);
  // Always try network first for manifest and favicon so PWA icon updates propagate fast.
  if (url.pathname === "/manifest.webmanifest" || url.pathname === "/favicon.ico") {
    try {
      const fresh = await fetch(request);
      if (fresh.ok && !isHtmlResponse(fresh) && fresh.headers.get("content-length") !== "0") {
        try {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, cleanResponse(fresh.clone()));
        } catch { /* ignore */ }
        return fresh;
      }
    } catch { /* fall back to cache below */ }
  }
  const cached = await matchAsset(request);
  if (cached && cached.headers.get("content-length") !== "0") return cached;
  try {
    const response = await fetch(request);
    if (response.ok && isHtmlResponse(response)) {
      // Pages' SPA fallback returns index.html (200) for missing asset paths.
      // Treat it as a miss so a bad chunk is never cached as HTML/JS.
      return new Response("", { status: 404, statusText: "Not Found" });
    }
    if (response.ok && response.headers.get("content-length") !== "0") {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, cleanResponse(response.clone()));
      } catch {
        /* Cache quota/private mode: still return the network response. */
      }
    }
    return response;
  } catch {
    return new Response("", { status: 504, statusText: "Offline" });
  }
}

let precachePromise = null;

/**
 * Fill the current cache with the remaining built assets after startup is idle.
 * Already-cached URLs are skipped; one failed asset never blocks the others.
 */
function precacheRemainingAssets() {
  if (precachePromise) return precachePromise;
  precachePromise = (async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(
      PRECACHE_URLS.map(async (url) => {
        if (url === "/") return;
        if (await cache.match(url)) return;
        const response = await fetch(new Request(url));
        if (!response.ok || isHtmlResponse(response)) {
          throw new Error(`Precache failed: ${url} (${response.status})`);
        }
        await cache.put(url, cleanResponse(response));
      })
    );
  })().finally(() => {
    precachePromise = null;
  });
  return precachePromise;
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "PRECACHE_ASSETS") return;
  const task = precacheRemainingAssets().catch(() => {});
  if (typeof event.waitUntil === "function") event.waitUntil(task);
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // The shell is the only install-critical asset; without it, fail install
      // so the previous worker stays in control and the browser retries later.
      const response = await fetch(new Request("/", { cache: "reload" }));
      if (!response.ok || !isHtmlResponse(response)) {
        throw new Error(`App shell precache failed (${response.status})`);
      }
      await cache.put("/", cleanResponse(response));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const times = await readCacheTimes();
      times[CACHE_NAME] = Date.now();
      let keys = [];
      try {
        keys = (await caches.keys()).filter((key) => key.startsWith("rizzbot-") && key !== META_CACHE);
      } catch {
        keys = [];
      }
      const older = keys
        .filter((key) => key !== CACHE_NAME)
        .sort((a, b) => (times[b] || 0) - (times[a] || 0))
        .slice(0, 2);
      const keep = new Set([CACHE_NAME, ...older]);
      await Promise.all(
        keys.filter((key) => !keep.has(key)).map((key) => caches.delete(key).catch(() => false))
      );
      const nextTimes = {};
      for (const key of keep) nextTimes[key] = times[key] || 0;
      await writeCacheTimes(nextTimes);
      await self.clients.claim();
    })()
  );
});

// Installed PWA share target. Store shared images in IndexedDB (+ memory fallback)
// so cold-start Android SW restarts never drop files before /chat claims them.
const SHARE_DB_NAME = "rizzbot-share-db";
const SHARE_STORE = "shares";
const shares = new Map();

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE)) db.createObjectStore(SHARE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putShareRecord(token, payload) {
  shares.set(token, payload);
  if (shares.size > 4) shares.delete(shares.keys().next().value);
  setTimeout(() => shares.delete(token), 120_000);
  try {
    const db = await openShareDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, "readwrite");
      tx.objectStore(SHARE_STORE).put(payload, token);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* Memory map still holds it for this isolate */ }
}

async function takeShareRecord(token) {
  const mem = shares.get(token);
  shares.delete(token);
  let rec = mem;
  try {
    const db = await openShareDb();
    const fromDb = await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, "readwrite");
      const store = tx.objectStore(SHARE_STORE);
      const getReq = store.get(token);
      getReq.onsuccess = () => {
        store.delete(token);
        resolve(getReq.result || null);
      };
      getReq.onerror = () => reject(getReq.error);
    });
    db.close();
    if (!rec && fromDb) rec = fromDb;
  } catch { /* ignore */ }
  return rec && rec.expires > Date.now() ? rec : null;
}

function normalizeSharedImage(f) {
  if (!(f instanceof File) || f.size <= 0) return null;
  const rawType = (f.type || "").toLowerCase().trim();
  let mime = rawType === "image/jpg" ? "image/jpeg" : rawType;
  if (!mime || mime === "application/octet-stream") {
    const name = (f.name || "").toLowerCase();
    if (name.endsWith(".png")) mime = "image/png";
    else if (name.endsWith(".jpg") || name.endsWith(".jpeg")) mime = "image/jpeg";
    else if (name.endsWith(".webp")) mime = "image/webp";
    else if (name.endsWith(".gif")) mime = "image/gif";
  }
  if (!/^image\/(png|jpeg|webp|gif|avif|heic|heif)$/i.test(mime)) return null;
  if (mime === f.type) return f;
  return new File([f], f.name || "screenshot.jpg", { type: mime, lastModified: f.lastModified });
}

async function receiveShare(request) {
  let token = "invalid";
  try {
    const form = await request.formData();
    const rawFiles = form.getAll("screenshots");
    const files = rawFiles.map(normalizeSharedImage).filter(Boolean).slice(0, 10);
    const sharedText = [form.get("title"), form.get("text")]
      .filter(v => typeof v === "string" && v.trim())
      .map(v => v.trim())
      .join("\n")
      .slice(0, 2000);
    const totalBytes = files.reduce((size, f) => size + f.size, 0);
    if ((files.length > 0 && totalBytes <= 50 * 1024 * 1024) || sharedText) {
      token = crypto.randomUUID();
      await putShareRecord(token, { files, text: sharedText, expires: Date.now() + 120_000 });
    }
  } catch { /* Open the composer with a recoverable error. */ }
  return Response.redirect(new URL("/chat?shared=" + encodeURIComponent(token), self.location.origin), 303);
}

self.addEventListener("message", event => {
  if (event.data?.type !== "claim-screenshots" || !event.ports[0]) return;
  const port = event.ports[0];
  const token = event.data.token;
  const job = takeShareRecord(token).then(rec => {
    port.postMessage(rec ? { files: rec.files || [], text: rec.text || "" } : { files: [], text: "" });
  }).catch(() => {
    port.postMessage({ files: [], text: "" });
  });
  if (typeof event.waitUntil === "function") event.waitUntil(job);
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method === "POST" && url.origin === self.location.origin && url.pathname === "/share") {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;
  // Never intercept API calls or our own service worker script.
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;
  if (request.headers.has("range")) return;

  if (request.mode === "navigate" && !isStaticAssetPath(url.pathname)) {
    event.respondWith(handleNavigation());
    return;
  }

  // Same-origin static assets (JS/CSS chunks, images, icons): cache-first, then network.
  event.respondWith(handleAsset(request));
});
