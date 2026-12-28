// Morrow service worker.
// - /_next/static/* and /fonts/*: immutable assets, cache first.
// - /mo/* images: stale-while-revalidate, refreshed in the background.
// - HTML navigations, Next.js RSC payloads (.txt / ?_rsc) and other same-origin GETs:
//   network first with cache fallback, so new releases show promptly and offline still works.
// - /api/*, non-GET, Range and cross-origin requests are never intercepted or cached.
// Bump CACHE when caching behavior changes; activate deletes every older cache.
const CACHE = 'morrow-v5';

const IMAGE_PATH = /\.(?:png|svg|ico|webp|jpe?g|gif)$/i;
const SENSITIVE_QUERY_KEYS = [
  'code',
  'state',
  'liff.state',
  'error',
  'error_description',
  'error_uri',
  'friendship_status_changed',
  'k',
  'id',
  'taskId',
  'gc_connected',
  'gc_error',
  'admin_token',
];

function hasSensitiveQuery(url) {
  if (!url.search) return false;
  for (const key of SENSITIVE_QUERY_KEYS) {
    if (url.searchParams.has(key)) return true;
  }
  for (const key of url.searchParams.keys()) {
    if (key.startsWith('gc_')) return true;
  }
  return false;
}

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

async function networkFirst(event, request, url) {
  const cache = await caches.open(CACHE);
  const sensitive = hasSensitiveQuery(url);
  const cacheKey = request.mode === 'navigate' && url.search ? `${url.origin}${url.pathname}` : request;
  try {
    const response = await fetch(request);
    if (!sensitive && isCacheable(response)) {
      event.waitUntil(cache.put(cacheKey, response.clone()).catch(() => undefined));
    }
    return response;
  } catch (error) {
    const cached = (await cache.match(cacheKey)) || (cacheKey !== request ? await cache.match(request) : undefined);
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
  if (path.startsWith('/_next/static/') || path.startsWith('/fonts/')) {
    event.respondWith(cacheFirst(event, request));
  } else if (path.startsWith('/mo/') && IMAGE_PATH.test(path)) {
    event.respondWith(staleWhileRevalidate(event, request));
  } else {
    // HTML navigations (/ and /mo/ included), RSC payloads (.txt, ?_rsc), manifest.json, etc.
    event.respondWith(networkFirst(event, request, url));
  }
});
