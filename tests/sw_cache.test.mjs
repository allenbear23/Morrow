import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ORIGIN = 'https://morrow.test';
const CACHE_NAME = 'morrow-v6';
const SW_SOURCE = readFileSync(new URL('../web/public/sw.js', import.meta.url), 'utf8');

function normalizeKey(key) {
  const href = typeof key === 'string' ? key : key.url;
  return new URL(href).href;
}

// Node's Response has type "default"; service worker network responses are "basic".
function cloneResponse(response) {
  const copy = response.clone();
  Object.defineProperty(copy, 'type', { value: response.type, configurable: true });
  Object.defineProperty(copy, 'redirected', { value: response.redirected, configurable: true });
  return copy;
}

class MockCache {
  constructor() {
    this.entries = new Map();
  }

  async match(key) {
    const stored = this.entries.get(normalizeKey(key));
    return stored ? cloneResponse(stored) : undefined;
  }

  async put(key, response) {
    this.entries.set(normalizeKey(key), cloneResponse(response));
  }

  async delete(key) {
    return this.entries.delete(normalizeKey(key));
  }

  keys() {
    return [...this.entries.keys()];
  }
}

class MockCacheStorage {
  constructor() {
    this.stores = new Map();
  }

  async open(name) {
    let cache = this.stores.get(name);
    if (!cache) {
      cache = new MockCache();
      this.stores.set(name, cache);
    }
    return cache;
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async delete(name) {
    return this.stores.delete(name);
  }

  async has(name) {
    return this.stores.has(name);
  }
}

function responseWith(body, { status = 200, contentType = 'text/html; charset=utf-8', type = 'basic', redirected = false } = {}) {
  const response = new Response(body, { status, headers: contentType ? { 'content-type': contentType } : {} });
  Object.defineProperty(response, 'type', { value: type, configurable: true });
  Object.defineProperty(response, 'redirected', { value: redirected, configurable: true });
  // Browsers keep Response.type/redirected across clone(); Node's clone() resets them.
  const cloneNative = response.clone.bind(response);
  response.clone = () => {
    const copy = cloneNative();
    Object.defineProperty(copy, 'type', { value: type, configurable: true });
    Object.defineProperty(copy, 'redirected', { value: redirected, configurable: true });
    return copy;
  };
  return response;
}

const html = (body) => responseWith(body, { contentType: 'text/html; charset=utf-8' });
const rsc = (body) => responseWith(body, { contentType: 'text/x-component' });
const asset = (body, contentType) => responseWith(body, { contentType });

function requestFor(pathOrUrl, { mode = 'cors', method = 'GET', headers } = {}) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${ORIGIN}${pathOrUrl}`;
  const request = new Request(url, { method, headers });
  Object.defineProperty(request, 'mode', { value: mode, configurable: true });
  return request;
}

function createHarness(fetchImpl) {
  const listeners = new Map();
  const cacheStorage = new MockCacheStorage();
  const calls = [];

  const sandbox = {
    URL,
    Request,
    Response,
    Headers,
    console,
    caches: cacheStorage,
    fetch: async (input, init) => {
      calls.push(typeof input === 'string' ? input : input.url);
      return fetchImpl(input, init);
    },
  };
  sandbox.self = {
    location: { origin: ORIGIN },
    addEventListener(type, listener) {
      const registered = listeners.get(type) ?? [];
      registered.push(listener);
      listeners.set(type, registered);
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  vm.createContext(sandbox);
  vm.runInContext(SW_SOURCE, sandbox, { filename: 'web/public/sw.js' });

  const openCache = () => cacheStorage.open(CACHE_NAME);
  const absolute = (pathOrUrl) => (pathOrUrl.startsWith('http') ? pathOrUrl : `${ORIGIN}${pathOrUrl}`);
  const seedCache = async (pathOrUrl, response) => {
    const cache = await openCache();
    await cache.put(absolute(pathOrUrl), response);
  };
  const cachedText = async (pathOrUrl) => {
    const cache = await openCache();
    const response = await cache.match(absolute(pathOrUrl));
    return response ? response.text() : undefined;
  };

  const dispatch = (request) => {
    const waits = [];
    let respondWithCalled = false;
    let responsePromise;
    const fetchListeners = listeners.get('fetch') ?? [];
    const listener = fetchListeners[0];
    assert.equal(typeof listener, 'function', 'sw.js registers a fetch listener');
    const event = {
      request,
      respondWith(value) {
        respondWithCalled = true;
        responsePromise = Promise.resolve(value);
      },
      waitUntil(value) {
        waits.push(Promise.resolve(value));
      },
    };
    listener(event);

    const waitForBackground = async () => {
      let index = 0;
      while (index < waits.length) {
        const pending = waits.slice(index);
        index = waits.length;
        await Promise.all(pending);
      }
    };

    return {
      intercepted: respondWithCalled,
      get response() {
        return responsePromise;
      },
      waitForBackground,
      async settle() {
        const response = responsePromise ? await responsePromise : undefined;
        await waitForBackground();
        return response;
      },
    };
  };

  return { dispatch, openCache, seedCache, cachedText, cacheStorage, calls };
}

describe('service worker page cache', () => {
  it('serves cached public HTML immediately and refreshes under the same navigation key', async () => {
    let releaseRefresh;
    let fetched = 0;
    const harness = createHarness((request) => {
      fetched += 1;
      assert.equal(request.url, `${ORIGIN}/timetable/?utm=repeat`);
      return new Promise((resolve) => {
        releaseRefresh = () => resolve(html('fresh timetable'));
      });
    });
    await harness.seedCache('/timetable/', html('cached timetable'));

    const result = harness.dispatch(requestFor('/timetable/?utm=repeat', { mode: 'navigate' }));
    assert.equal(result.intercepted, true);
    const response = await result.response;
    assert.equal(await response.text(), 'cached timetable');
    assert.equal(fetched, 1, 'background refresh started');
    assert.equal(await harness.cachedText('/timetable/'), 'cached timetable');
    assert.equal(await harness.cachedText('/timetable/?utm=repeat'), undefined);

    releaseRefresh();
    await result.waitForBackground();
    assert.equal(await harness.cachedText('/timetable/'), 'fresh timetable');
    assert.deepEqual((await harness.openCache()).keys(), [`${ORIGIN}/timetable/`]);
  });

  it('fetches uncached public HTML from the network and caches it', async () => {
    const harness = createHarness(async () => html('first visit'));
    const result = harness.dispatch(requestFor('/', { mode: 'navigate' }));
    const response = await result.settle();
    assert.equal(await response.text(), 'first visit');
    assert.equal(harness.calls.length, 1);
    assert.equal(await harness.cachedText('/'), 'first visit');
  });

  it('keeps the cached HTML when background refresh fails or is not cacheable', async () => {
    let refresh = () => Promise.reject(new Error('offline'));
    const harness = createHarness(() => refresh());
    await harness.seedCache('/timetable/', html('good'));

    let result = harness.dispatch(requestFor('/timetable/', { mode: 'navigate' }));
    let response = await result.response;
    assert.equal(await response.text(), 'good');
    await result.waitForBackground();
    assert.equal(await harness.cachedText('/timetable/'), 'good');

    refresh = async () => responseWith('server error', { status: 500 });
    result = harness.dispatch(requestFor('/timetable/', { mode: 'navigate' }));
    response = await result.response;
    assert.equal(await response.text(), 'good');
    await result.waitForBackground();
    assert.equal(await harness.cachedText('/timetable/'), 'good');

    refresh = async () => responseWith('redirected', { redirected: true });
    result = harness.dispatch(requestFor('/timetable/', { mode: 'navigate' }));
    response = await result.response;
    assert.equal(await response.text(), 'good');
    await result.waitForBackground();
    assert.equal(await harness.cachedText('/timetable/'), 'good');
  });

  it('is network first for sensitive queries and never reads or writes the cache', async () => {
    let mode = 'ok';
    const harness = createHarness(async (request) => {
      if (mode === 'fail') throw new Error('offline');
      return html(`network ${new URL(request.url).searchParams.get('code')}`);
    });
    await harness.seedCache('/timetable/', html('cached timetable'));

    let result = harness.dispatch(requestFor('/timetable/?code=secret', { mode: 'navigate' }));
    assert.equal(result.intercepted, true);
    let response = await result.settle();
    assert.equal(await response.text(), 'network secret');
    assert.equal(harness.calls.length, 1);
    assert.equal(await harness.cachedText('/timetable/'), 'cached timetable');
    assert.equal(await harness.cachedText('/timetable/?code=secret'), undefined);

    // No cached fallback either: a sensitive navigation must not read the cache.
    mode = 'fail';
    result = harness.dispatch(requestFor('/timetable/?code=other', { mode: 'navigate' }));
    await assert.rejects(result.settle(), /offline/);
    assert.equal(harness.calls.length, 2);
    assert.equal(await harness.cachedText('/timetable/'), 'cached timetable');
  });

  it('keeps auth shells network first for HTML and their RSC/.txt paths', async () => {
    const authPaths = [
      '/admin/',
      '/admin',
      '/admin/index.txt',
      '/me/',
      '/me/index.txt',
      '/confirm-task/',
      '/confirm-task/index.txt',
      '/slides/admin/',
      '/slides/admin/index.txt',
      '/slides/desk/',
      '/slides/desk/index.txt',
      '/music/admin/',
      '/music/admin/index.txt',
      '/music/play/',
      '/music/play/index.txt',
    ];
    for (const path of authPaths) {
      const contentType = path.endsWith('.txt') ? 'text/x-component' : 'text/html; charset=utf-8';
      const harness = createHarness(async () => responseWith(`fresh ${path}`, { contentType }));
      await harness.seedCache(path, responseWith(`stale ${path}`, { contentType }));
      const result = harness.dispatch(requestFor(path, { mode: path.endsWith('.txt') ? 'cors' : 'navigate' }));
      const response = await result.settle();
      assert.equal(await response.text(), `fresh ${path}`, `network first for ${path}`);
      assert.equal(harness.calls.length, 1);
      assert.equal(await harness.cachedText(path), `fresh ${path}`);
    }
  });

  it('uses stale-while-revalidate for public content paths', async () => {
    const publicPaths = ['/', '/timetable/', '/mo/', '/guide/', '/terms/', '/privacy/', '/slides/', '/music/'];
    for (const path of publicPaths) {
      let releaseRefresh;
      let fetched = 0;
      const harness = createHarness(() => {
        fetched += 1;
        return new Promise((resolve) => {
          releaseRefresh = () => resolve(html(`fresh ${path}`));
        });
      });
      await harness.seedCache(path, html(`cached ${path}`));
      const result = harness.dispatch(requestFor(path, { mode: 'navigate' }));
      const response = await result.response;
      assert.equal(await response.text(), `cached ${path}`, `cached first for ${path}`);
      assert.equal(fetched, 1);
      releaseRefresh();
      await result.waitForBackground();
      assert.equal(await harness.cachedText(path), `fresh ${path}`);
    }
  });

  it('uses stale-while-revalidate for public .txt and ?_rsc payloads without colliding with HTML', async () => {
    let releaseRefresh;
    let fetchMode = 'first';
    const harness = createHarness((request) => {
      const url = new URL(request.url);
      if (fetchMode === 'first') return Promise.resolve(rsc(`v1 ${url.pathname}${url.search}`));
      if (fetchMode === 'html') return Promise.resolve(html('html page'));
      return new Promise((resolve) => {
        releaseRefresh = () => resolve(rsc('v2 rsc'));
      });
    });

    // A public .txt payload is cached, then served stale while revalidating.
    let result = harness.dispatch(requestFor('/timetable/index.txt'));
    let response = await result.settle();
    assert.equal(await response.text(), 'v1 /timetable/index.txt');
    assert.equal(await harness.cachedText('/timetable/index.txt'), 'v1 /timetable/index.txt');

    fetchMode = 'pending';
    result = harness.dispatch(requestFor('/timetable/index.txt?_rsc=different'));
    response = await result.response;
    assert.equal(await response.text(), 'v1 /timetable/index.txt');
    releaseRefresh();
    await result.waitForBackground();
    assert.equal(await harness.cachedText('/timetable/index.txt'), 'v2 rsc');

    // A ?_rsc payload shares a stable key across cache-busting values.
    fetchMode = 'first';
    result = harness.dispatch(requestFor('/music/?_rsc=aaa'));
    response = await result.settle();
    assert.equal(await response.text(), 'v1 /music/?_rsc=aaa');

    fetchMode = 'pending';
    result = harness.dispatch(requestFor('/music/?_rsc=bbb'));
    response = await result.response;
    assert.equal(await response.text(), 'v1 /music/?_rsc=aaa');
    releaseRefresh();
    await result.waitForBackground();
    assert.equal(await harness.cachedText('/music/?_rsc'), 'v2 rsc');

    // RSC payloads on an HTML URL never collide with the HTML document cache entry.
    fetchMode = 'html';
    result = harness.dispatch(requestFor('/music/', { mode: 'navigate' }));
    response = await result.settle();
    assert.equal(await response.text(), 'html page');
    assert.equal(await harness.cachedText('/music/'), 'html page');
  });

  it('treats ?_rsc document navigations as HTML and requests reloads network first', async () => {
    const harness = createHarness(async (request) => {
      const url = new URL(request.url);
      if (url.searchParams.has('_rsc')) return html('document with rsc query');
      return html(`fresh ${url.pathname}${url.search}`);
    });

    // A document navigation to /timetable/?_rsc=... is HTML, not an RSC payload.
    let result = harness.dispatch(requestFor('/timetable/?_rsc=abc', { mode: 'navigate' }));
    let response = await result.settle();
    assert.equal(await response.text(), 'document with rsc query');
    assert.equal(await harness.cachedText('/timetable/'), 'document with rsc query');
    assert.equal(await harness.cachedText('/timetable/?_rsc'), undefined);

    // A real RSC fetch keeps its own key and does not read the HTML document.
    const rscHarness = createHarness(async () => rsc('rsc payload'));
    await rscHarness.seedCache('/timetable/?_rsc', rsc('cached rsc'));
    result = rscHarness.dispatch(requestFor('/timetable/?_rsc=abc', { mode: 'cors' }));
    response = await result.settle();
    assert.equal(await response.text(), 'cached rsc');

    // Browser reload (cache: no-cache) bypasses stale-first and fetches fresh HTML.
    let fetched = 0;
    const reloadHarness = createHarness(async () => {
      fetched += 1;
      return html('reloaded fresh');
    });
    await reloadHarness.seedCache('/timetable/', html('stale timetable'));
    const reloadRequest = new Request(`${ORIGIN}/timetable/`, { cache: 'no-cache' });
    Object.defineProperty(reloadRequest, 'mode', { value: 'navigate', configurable: true });
    result = reloadHarness.dispatch(reloadRequest);
    response = await result.settle();
    assert.equal(await response.text(), 'reloaded fresh');
    assert.equal(fetched, 1);
    assert.equal(await reloadHarness.cachedText('/timetable/'), 'reloaded fresh');
  });

  it('refuses to cache a wrong MIME response on an RSC key and drops a poisoned entry', async () => {
    let harness = createHarness(async () => responseWith('<html>challenge</html>', { contentType: 'text/html' }));
    let result = harness.dispatch(requestFor('/timetable/index.txt'));
    let response = await result.settle();
    assert.equal(await response.text(), '<html>challenge</html>');
    assert.equal(await harness.cachedText('/timetable/index.txt'), undefined, 'HTML must not poison the RSC key');

    // A cached entry with the wrong type is evicted and fetched fresh.
    harness = createHarness(async () => rsc('good rsc'));
    await harness.seedCache('/timetable/index.txt', html('poisoned'));
    result = harness.dispatch(requestFor('/timetable/index.txt'));
    response = await result.settle();
    assert.equal(await response.text(), 'good rsc');
    assert.equal(await harness.cachedText('/timetable/index.txt'), 'good rsc');

    // Likewise an RSC payload must not replace an HTML document.
    const htmlHarness = createHarness(async () => rsc('rsc on html url'));
    await htmlHarness.seedCache('/timetable/', html('good html'));
    result = htmlHarness.dispatch(requestFor('/timetable/', { mode: 'navigate' }));
    response = await result.settle();
    assert.equal(await response.text(), 'good html');
    assert.equal(await htmlHarness.cachedText('/timetable/'), 'good html');
  });

  it('does not intercept API, sw.js, non-GET, Range or cross-origin requests', async () => {
    const harness = createHarness(async () => html('must not be fetched by sw'));
    const cases = [
      ['API path', requestFor('/api/session')],
      ['API root', requestFor('/api')],
      ['sw.js', requestFor('/sw.js')],
      ['POST page', requestFor('/timetable/', { method: 'POST' })],
      ['Range GET', requestFor('/timetable/', { headers: { range: 'bytes=0-99' } })],
      ['cross-origin', requestFor('https://other.test/timetable/', { mode: 'navigate' })],
    ];
    for (const [name, request] of cases) {
      const result = harness.dispatch(request);
      assert.equal(result.intercepted, false, name);
    }
    assert.equal(harness.calls.length, 0);
  });

  it('keeps immutable assets cache first and /mo images stale-while-revalidate', async () => {
    let releaseImage;
    let imageFetched = 0;
    const harness = createHarness((request) => {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/mo/')) {
        imageFetched += 1;
        return new Promise((resolve) => {
          releaseImage = () => resolve(asset('new image', 'image/png'));
        });
      }
      return Promise.resolve(asset('new asset', 'text/javascript'));
    });
    await harness.seedCache('/_next/static/app.js', asset('cached asset', 'text/javascript'));
    await harness.seedCache('/mo/app-192.png', asset('cached image', 'image/png'));

    let result = harness.dispatch(requestFor('/_next/static/app.js'));
    let response = await result.settle();
    assert.equal(await response.text(), 'cached asset');
    assert.equal(harness.calls.length, 0, 'immutable asset served from cache without network');

    result = harness.dispatch(requestFor('/mo/app-192.png'));
    response = await result.response;
    assert.equal(await response.text(), 'cached image');
    assert.equal(imageFetched, 1);
    releaseImage();
    await result.waitForBackground();
    assert.equal(await harness.cachedText('/mo/app-192.png'), 'new image');
  });
});
