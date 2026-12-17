const CACHE_NAME = 'morrow-cache-v3';
const STATIC_ASSETS = [
  '/',
  '/style.css',
  '/app.js',
  '/vendor/anime.min.js',
  '/css/foundation.css',
  '/css/fonts.css',
  '/css/morrow.css',
  '/mo/Mo-Small-Light.svg',
  '/mo/Mo-Small-Dark.svg',
  '/manifest.json'
];

// 安裝階段快取核心靜態資源
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS);
    }).then(() => self.skipWaiting())
  );
});

// 啟動階段清理舊快取
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

// 請求攔截與離線處理
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // 略過非 GET 請求或第三方擴充請求
  if (event.request.method !== 'GET' || !url.protocol.startsWith('http')) {
    return;
  }

  // API 請求：優先走網路，失敗時嘗試快取
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // 靜態資源與頁面：Stale-While-Revalidate 策略
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      const fetchPromise = fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});

