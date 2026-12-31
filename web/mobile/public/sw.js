// Minimal PWA service worker for Agenta (/m).
//
// Deliberately network-only for all API, auth, runtime config (__env.js), SSE streams, and
// normal page loads so stale credentials or stale deployment config can never be served.
// Only caches the offline fallback page so navigating without a connection shows a clean
// recovery screen instead of a browser error.

const CACHE_NAME = "agenta-pwa-v1"
const OFFLINE_URL = "/m/offline.html"
const PRECACHE_URLS = [OFFLINE_URL]

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches
            .open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_URLS))
            .then(() => self.skipWaiting()),
    )
})

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) =>
                Promise.all(
                    keys
                        .filter((key) => key.startsWith("agenta-pwa-") && key !== CACHE_NAME)
                        .map((key) => caches.delete(key)),
                ),
            )
            .then(() => self.clients.claim()),
    )
})

self.addEventListener("fetch", (event) => {
    const {request} = event
    if (request.mode !== "navigate" || request.method !== "GET") return

    const url = new URL(request.url)
    if (url.origin !== self.location.origin) return
    const isAppPath = url.pathname === "/m" || url.pathname.startsWith("/m/")
    // The embed widget keeps the browser's own error page, same segment rule as isEmbedPath.
    if (!isAppPath || /^\/m\/embed(\/|$)/.test(url.pathname)) return

    event.respondWith(
        fetch(request).catch(async () => {
            const cache = await caches.open(CACHE_NAME)
            const fallback = await cache.match(OFFLINE_URL)
            return fallback || Response.error()
        }),
    )
})
