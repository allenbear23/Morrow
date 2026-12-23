// Morrow service worker.
// - /_next/static/*: content-hashed build output, cache first (immutable per build).
// - /fonts/* and /mo/* images: stale-while-revalidate, refreshed in the background.
// - HTML navigations, Next.js RSC payloads (.txt / ?_rsc) and other same-origin GETs:
//   network first with cache fallback, so new releases show promptly and offline still works.
// - /api/*, non-GET, Range and cross-origin requests are never intercepted or cached.
// Bump CACHE when caching behavior changes; activate deletes every older cache.
const CACHE = 'morrow-v3';

const IMAGE_PATH = /\.(?:png|svg|ico|webp|jpe?g|gif)$/i;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

// Only complete, same-origin 200 responses may enter the cache.
function isCacheable(response) {
  return Boolean(response) && response.status === 200 && response.type === 'basic' && !response.redirected;
}

// Scripts, styles, fonts and images must never be replaced by an HTML error, challenge, or empty MIME response.
function isCacheableAsset(response, requestUrl) {
  if (!isCacheable(response)) return false;
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (!type || type.includes('text/html')) return false;
  if (requestUrl) {
    const path = new URL(requestUrl).pathname.toLowerCase();
    if (path.endsWith('.css') && !type.includes('text/css')) return false;
    if (path.endsWith('.js') && !type.includes('javascript')) return false;
  }
  return true;
}

async function cacheFirst(event, request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached && isCacheableAsset(cached, request.url)) return cached;
  if (cached) event.waitUntil(cache.delete(request).catch(() => undefined));
  const response = await fetch(request);
  if (isCacheableAsset(response, request.url)) {
    event.waitUntil(cache.put(request, response.clone()).catch(() => undefined));
  }
  return response;
}

async function refreshInBackground(request, cache) {
  try {
    const response = await fetch(request);
    if (isCacheableAsset(response)) await cache.put(request, response.clone());
  } catch {
    // Offline or network error: keep serving the cached copy.
  }
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) {
    event.waitUntil(refreshInBackground(request, cache));
    return cached;
  }
  const response = await fetch(request);
  if (isCacheableAsset(response)) {
    event.waitUntil(cache.put(request, response.clone()).catch(() => undefined));
  }
  return response;
}

async function networkFirst(event, request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      event.waitUntil(cache.put(request, response.clone()).catch(() => undefined));
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;

  const path = url.pathname;
  if (path.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(event, request));
  } else if (path.startsWith('/fonts/') || (path.startsWith('/mo/') && IMAGE_PATH.test(path))) {
    event.respondWith(staleWhileRevalidate(event, request));
  } else {
    // HTML navigations (/ and /mo/ included), RSC payloads (.txt, ?_rsc), manifest.json, etc.
    event.respondWith(networkFirst(event, request));
  }
});
