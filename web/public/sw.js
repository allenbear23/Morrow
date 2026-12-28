// Morrow service worker.
// - /_next/static/* and /fonts/*: immutable assets, cache first.
// - /mo/* images: stale-while-revalidate, refreshed in the background.
// - Public HTML pages and Next.js RSC payloads (.txt files, ?_rsc or RSC: 1
//   requests): stale-while-revalidate. Repeat navigations paint from the cached
//   copy immediately while a background refresh updates it. Queries are ignored
//   in the cache key, except RSC payloads fetched from an HTML URL keep a
//   separate key so they never collide with the HTML document. Browser reloads
//   (request.cache no-cache/reload/no-store) and all auth shells stay network
//   first. A cached page must have the right MIME type (HTML vs RSC payload).
// - Sensitive/auth shells (/admin, /me, /confirm-task, /slides/admin*,
//   /slides/desk*, /music/admin*, /music/play*, including their RSC .txt payloads)
//   and other same-origin GETs (e.g. manifest.json): network first with cache
//   fallback, so new releases and auth shells show promptly and offline still works.
// - Requests with sensitive query keys (sign-in codes, tokens, task ids, gc_*):
//   network first, never read from or written to the cache.
// - /api/*, /sw.js, non-GET, Range and cross-origin requests are never intercepted.
// Bump CACHE when caching behavior changes; activate deletes every older cache.
const CACHE = 'morrow-v6';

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

// Auth and admin surfaces stay network first so a deploy or sign-out is visible immediately.
function isAuthShellPath(pathname) {
  return (
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/me' ||
    pathname.startsWith('/me/') ||
    pathname === '/confirm-task' ||
    pathname.startsWith('/confirm-task/') ||
    pathname.startsWith('/slides/admin') ||
    pathname.startsWith('/slides/desk') ||
    pathname.startsWith('/music/admin') ||
    pathname.startsWith('/music/play')
  );
}

function isRscRequest(request, url) {
  if (url.pathname.endsWith('.txt')) return true;
  const rsc = request.headers && typeof request.headers.get === 'function' ? request.headers.get('rsc') : null;
  if (rsc === '1') return true;
  // A document navigation to /page/?_rsc=... is still an HTML document, not an RSC payload.
  if (request.mode === 'navigate') return false;
  return url.searchParams.has('_rsc');
}

// HTML navigations: explicit navigations, .html files, trailing slashes and
// extensionless routes. RSC payloads: .txt files, ?_rsc and the RSC: 1 header.
function isPageRequest(request, url) {
  if (url.pathname.startsWith('/_next/')) return false;
  if (isRscRequest(request, url)) return true;
  const path = url.pathname;
  if (request.mode === 'navigate' || path.endsWith('.html') || path.endsWith('/')) return true;
  const lastSegment = path.slice(path.lastIndexOf('/') + 1);
  return !lastSegment.includes('.');
}

// Stable cache key for HTML/RSC: ignore query strings (including Next's cache
// busting _rsc value), but keep RSC payloads on an HTML URL separate from HTML.
function pageCacheKey(request, url) {
  const base = `${url.origin}${url.pathname}`;
  if (isRscRequest(request, url) && !url.pathname.endsWith('.txt')) return `${base}?_rsc`;
  return base;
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

// A cached HTML entry must stay HTML, and an RSC entry must stay an RSC payload;
// a 200 challenge/error page with the wrong MIME type must not poison the stable key.
function isCacheablePage(response, request, url) {
  if (!isCacheable(response)) return false;
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (!type) return false;
  if (isRscRequest(request, url)) return type.includes('text/x-component') || type.includes('text/plain');
  return type.includes('text/html');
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

// Refresh must write under the key lookup used, and must never replace a good
// cached entry with an error, redirect, opaque response or failed write.
async function refreshInBackground(request, cache, cacheKey, validate) {
  try {
    const response = await fetch(request);
    if (validate(response, request.url)) await cache.put(cacheKey, response.clone());
  } catch {
    // Offline, network error, or failed write: keep serving the cached copy.
  }
}

async function staleWhileRevalidate(event, request, cacheKey, validate) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(cacheKey);
  if (cached && validate(cached, request.url)) {
    event.waitUntil(refreshInBackground(request, cache, cacheKey, validate));
    return cached;
  }
  if (cached) event.waitUntil(cache.delete(cacheKey).catch(() => undefined));
  const response = await fetch(request);
  if (validate(response, request.url)) {
    event.waitUntil(cache.put(cacheKey, response.clone()).catch(() => undefined));
  }
  return response;
}

async function networkFirst(event, request, url, validate) {
  // Sensitive queries bypass the cache entirely: no read, write, or offline fallback.
  if (hasSensitiveQuery(url)) return fetch(request);
  const cache = await caches.open(CACHE);
  const page = isPageRequest(request, url);
  const cacheKey = page ? pageCacheKey(request, url) : request;
  const check = validate || (page ? (response) => isCacheablePage(response, request, url) : (response) => isCacheable(response));
  try {
    const response = await fetch(request);
    if (check(response, request.url)) {
      event.waitUntil(cache.put(cacheKey, response.clone()).catch(() => undefined));
    }
    return response;
  } catch (error) {
    const cached = (await cache.match(cacheKey)) || (cacheKey !== request ? await cache.match(request) : undefined);
    if (cached) return cached;
    throw error;
  }
}

// A browser reload asks the server for fresh bytes: skip the stale-first path for pages.
function isReload(request) {
  return request.cache === 'no-cache' || request.cache === 'reload' || request.cache === 'no-store';
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  if (path === '/api' || path.startsWith('/api/') || path === '/sw.js') return;

  // Sign-in codes, tokens and other sensitive queries never touch the cache.
  if (hasSensitiveQuery(url)) {
    event.respondWith(networkFirst(event, request, url));
    return;
  }

  if (path.startsWith('/_next/static/') || path.startsWith('/fonts/')) {
    event.respondWith(cacheFirst(event, request));
  } else if (path.startsWith('/mo/') && IMAGE_PATH.test(path)) {
    event.respondWith(staleWhileRevalidate(event, request, request, isCacheableAsset));
  } else if (isAuthShellPath(path) || !isPageRequest(request, url) || isReload(request)) {
    // Auth shells (HTML and matching .txt/RSC payloads), reloads and non-page GETs like manifest.json.
    event.respondWith(networkFirst(event, request, url));
  } else {
    // Public HTML pages and RSC payloads: serve cached immediately, refresh in the background.
    const validate = (response) => isCacheablePage(response, request, url);
    event.respondWith(staleWhileRevalidate(event, request, pageCacheKey(request, url), validate));
  }
});
