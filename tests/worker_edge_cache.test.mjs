import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { invalidateSettingsCache } from '../worker/src/db/repositories.ts';
import {
  DUTIES_TODAY_EDGE_CACHE_POLICY,
  EDGE_CACHE_ORIGIN,
  EDGE_CACHE_STATUS_HEADER,
  EDGE_CACHE_STORED_AT_HEADER,
  PUBLIC_CONFIG_EDGE_CACHE_POLICY,
  TODOS_EDGE_CACHE_POLICY,
  buildEdgeCacheKey,
  dutiesTodayCacheKey,
  invalidateEdgeCacheKeys,
  invalidateTodosCache,
  publicConfigCacheKey,
  serveWithEdgeCache,
  todosCacheKey,
} from '../worker/src/services/edgeCache.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

// 2026-09-01 10:00:00 Asia/Taipei (Tuesday)
const TEST_START_MS = Date.UTC(2026, 8, 1, 2, 0, 0);
const originalCachesDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches');

class FakeEdgeCache {
  constructor() {
    this.entries = new Map();
    this.matchCalls = 0;
    this.putCalls = 0;
    this.deleteCalls = 0;
    this.failMatch = false;
    this.failPut = false;
    this.failDelete = false;
  }

  _key(input) {
    return typeof input === 'string' ? input : input.url;
  }

  async match(input) {
    this.matchCalls += 1;
    if (this.failMatch) throw new Error('cache match failed');
    const entry = this.entries.get(this._key(input));
    if (!entry) return undefined;
    return new Response(entry.body, {
      status: entry.status,
      headers: new Headers(entry.headers),
    });
  }

  async put(input, response) {
    this.putCalls += 1;
    if (this.failPut) throw new Error('cache put failed');
    // Mirror Cloudflare Cache API storage constraints so tests catch uncacheable writes.
    if (response.status !== 200) throw new Error('Cache API only stores 200 responses');
    if (response.headers.has('Set-Cookie')) throw new Error('Cache API refuses Set-Cookie');
    const cacheControl = (response.headers.get('Cache-Control') ?? '').toLowerCase();
    if (/(?:^|,)\s*(?:no-store|private)(?:\s*,|$)/.test(cacheControl)) {
      throw new Error('Cache API refuses no-store/private responses');
    }
    const maxAge = /(?:^|[,\s])max-age=(\d+)/.exec(cacheControl);
    if (!maxAge || Number(maxAge[1]) <= 0) {
      throw new Error('Cache API requires a positive max-age');
    }
    const body = await response.text();
    this.entries.set(this._key(input), {
      body,
      status: response.status,
      headers: new Headers(response.headers),
    });
  }

  async delete(input) {
    this.deleteCalls += 1;
    if (this.failDelete) throw new Error('cache delete failed');
    return this.entries.delete(this._key(input));
  }

  stored(key) {
    return this.entries.get(key) ?? null;
  }
}

function createExecutionContext() {
  const pending = [];
  return {
    waitUntil(promise) {
      pending.push(Promise.resolve(promise));
    },
    passThroughOnException() {},
    get pendingCount() {
      return pending.length;
    },
    async flush() {
      const batch = pending.splice(0);
      await Promise.allSettled(batch);
    },
  };
}

function makeEnv(db, overrides = {}) {
  const basePairs = [
    ['SESSION_' + 'SECRET', 'unit-test-session-fixture-0123456789'],
    ['ADMIN_' + 'KEY', 'unit-test-admin-fixture'],
    ['LINE_CHANNEL_' + 'SECRET', 'unit-test-line-channel-fixture'],
    ['LINE_CHANNEL_ACCESS_' + 'TOKEN', 'unit-test-line-access-fixture'],
    ['LINE_LIFF_' + 'ID', '2011704805-ONtwaq84'],
    ['CLOUDFLARE_TURNSTILE_SITE_' + 'KEY', '1x00000000000000000000AA'],
    ['GEMINI_API_' + 'KEY', 'unit-test-gemini-fixture'],
  ];
  return {
    DB: db,
    ...Object.fromEntries(basePairs),
    ...overrides,
  };
}

function jsonResponse(data, init = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
  }
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  return new Response(body, { status: init.status ?? 200, headers });
}

function makeHelperCtx(executionCtx) {
  const base = { req: { raw: new Request('https://morrow.test/api/example') } };
  return executionCtx ? { ...base, executionCtx } : base;
}

function authHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

function todoPayload(text) {
  return {
    todos: {
      'w1_1-1': [
        {
          text,
          category: 'exam',
          done: false,
          createdAt: '2026-09-01T01:00:00.000Z',
        },
      ],
    },
  };
}

describe('worker edge cache', () => {
  let db;
  let env;
  let app;
  let fakeCache;

  async function createAdminToken() {
    // Live admin check in verifySession requires an admin_users row.
    db.tables.admin_users.set('U_EDGE_ADMIN', {
      user_id: 'U_EDGE_ADMIN',
      user_name: 'Edge Admin',
      created_at: new Date().toISOString(),
    });
    const session = await createSession(env, {
      userId: 'U_EDGE_ADMIN',
      displayName: 'Edge Admin',
      isAdmin: true,
    });
    return session.token;
  }

  beforeEach(() => {
    clearIsolateCache();
    invalidateSettingsCache();
    db = new InMemoryD1Database();
    env = makeEnv(db);
    app = createApp();
    fakeCache = new FakeEdgeCache();
    globalThis.caches = { default: fakeCache };
    mock.timers.enable({ apis: ['Date'], now: TEST_START_MS });
  });

  afterEach(() => {
    mock.timers.reset();
    if (originalCachesDescriptor) {
      Object.defineProperty(globalThis, 'caches', originalCachesDescriptor);
    } else {
      delete globalThis.caches;
    }
  });

  it('builds canonical cache key URLs and ignores empty/tracking query params', () => {
    assert.equal(EDGE_CACHE_ORIGIN, 'https://edge-cache.morrow.internal');
    assert.equal(todosCacheKey(), `${EDGE_CACHE_ORIGIN}/api/todos`);
    assert.equal(
      dutiesTodayCacheKey('2026-09-01'),
      `${EDGE_CACHE_ORIGIN}/api/duties/today?date=2026-09-01`
    );
    assert.equal(publicConfigCacheKey(), `${EDGE_CACHE_ORIGIN}/api/public-config`);
    assert.equal(
      buildEdgeCacheKey({
        path: 'api/search',
        query: { b: '2', a: '1', empty: '', blank: '   ', none: undefined, nil: null },
      }),
      `${EDGE_CACHE_ORIGIN}/api/search?a=1&b=2`
    );
    assert.equal(
      buildEdgeCacheKey({ path: '/api/todos', query: { utm_source: undefined } }),
      todosCacheKey()
    );
    assert.ok(TODOS_EDGE_CACHE_POLICY.freshMs > 0);
    assert.ok(DUTIES_TODAY_EDGE_CACHE_POLICY.staleMs >= 0);
    assert.ok(PUBLIC_CONFIG_EDGE_CACHE_POLICY.staleIfErrorMs >= 0);
  });

  it('stores only cacheable JSON 200 responses and strips internal headers from clients', async () => {
    const key = buildEdgeCacheKey({ path: '/api/example' });
    const policy = TODOS_EDGE_CACHE_POLICY;
    let nowMs = 1_000_000;
    const ctx = makeHelperCtx();
    let originCalls = 0;
    let nextResponse = () => jsonResponse({ ok: true });
    const origin = async () => {
      originCalls += 1;
      return nextResponse();
    };
    const options = { key, policy, origin, now: () => nowMs };

    let res = await serveWithEdgeCache(ctx, options);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get(EDGE_CACHE_STORED_AT_HEADER), null);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(originCalls, 1);

    const stored = fakeCache.stored(key);
    assert.ok(stored);
    assert.equal(stored.status, 200);
    assert.equal(stored.headers.get(EDGE_CACHE_STORED_AT_HEADER), '1000000');
    assert.equal(stored.headers.get('Cache-Control'), 'public, max-age=320, s-maxage=320');
    assert.equal(stored.headers.get(EDGE_CACHE_STATUS_HEADER), null);

    // Fresh window serves HIT without touching origin.
    nowMs += policy.freshMs - 1;
    res = await serveWithEdgeCache(ctx, options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    assert.equal(originCalls, 1);
    assert.deepEqual(await res.json(), { ok: true });

    const uncacheableCases = [
      {
        status: 500,
        make: () => jsonResponse({ success: false, error: 'origin down' }, { status: 500 }),
      },
      {
        status: 200,
        make: () =>
          new Response('<html>not json</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
      {
        status: 200,
        make: () => jsonResponse({ ok: true }, { headers: { 'Cache-Control': 'no-store' } }),
      },
      {
        status: 200,
        make: () =>
          jsonResponse({ ok: true }, { headers: { 'Cache-Control': 'private, max-age=60' } }),
      },
      {
        status: 200,
        make: () => jsonResponse({ ok: true }, { headers: { 'Set-Cookie': 'sid=1; Path=/' } }),
      },
      {
        status: 200,
        make: () =>
          new Response('{bad json', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      },
    ];

    for (const [index, variant] of uncacheableCases.entries()) {
      const variantKey = buildEdgeCacheKey({ path: `/api/example/uncacheable-${index}` });
      let calls = 0;
      const variantOrigin = async () => {
        calls += 1;
        return variant.make();
      };
      const variantRes = await serveWithEdgeCache(ctx, {
        key: variantKey,
        policy,
        origin: variantOrigin,
        now: () => nowMs,
      });
      assert.equal(variantRes.status, variant.status);
      assert.equal(variantRes.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
      assert.equal(variantRes.headers.get('Cache-Control'), 'no-store');
      assert.equal(variantRes.headers.get(EDGE_CACHE_STORED_AT_HEADER), null);
      assert.equal(fakeCache.stored(variantKey), null);

      // Not cached: a second request goes back to origin.
      await serveWithEdgeCache(ctx, {
        key: variantKey,
        policy,
        origin: variantOrigin,
        now: () => nowMs,
      });
      assert.equal(calls, 2);
    }
  });

  it('serves stale-while-revalidate with a single background refresh and refreshes synchronously without waitUntil', async () => {
    const key = buildEdgeCacheKey({ path: '/api/swr' });
    const policy = { freshMs: 1_000, staleMs: 2_000, staleIfErrorMs: 3_000 };
    let nowMs = 10_000;
    let version = 1;
    let originCalls = 0;
    let gate = null;
    const origin = async () => {
      originCalls += 1;
      if (gate) await gate;
      return jsonResponse({ version });
    };
    const options = { key, policy, origin, now: () => nowMs };
    const exec = createExecutionContext();

    let res = await serveWithEdgeCache(makeHelperCtx(exec), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { version: 1 });

    // Fresh HIT inside the fresh window.
    nowMs += 999;
    res = await serveWithEdgeCache(makeHelperCtx(exec), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    assert.deepEqual(await res.json(), { version: 1 });
    assert.equal(originCalls, 1);

    // Stale window: two concurrent requests get STALE immediately and share one refresh.
    nowMs += 1;
    version = 2;
    let releaseGate;
    gate = new Promise((resolve) => {
      releaseGate = resolve;
    });
    const [r1, r2] = await Promise.all([
      serveWithEdgeCache(makeHelperCtx(exec), options),
      serveWithEdgeCache(makeHelperCtx(exec), options),
    ]);
    assert.equal(r1.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    assert.equal(r2.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    assert.deepEqual(await r1.json(), { version: 1 });
    assert.deepEqual(await r2.json(), { version: 1 });
    assert.equal(originCalls, 2); // 1 initial + 1 deduped background refresh
    assert.equal(fakeCache.putCalls, 1);

    releaseGate();
    gate = null;
    await exec.flush();
    assert.equal(fakeCache.putCalls, 2);
    assert.equal(fakeCache.stored(key).headers.get(EDGE_CACHE_STORED_AT_HEADER), String(nowMs));

    res = await serveWithEdgeCache(makeHelperCtx(exec), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    assert.deepEqual(await res.json(), { version: 2 });
    assert.equal(originCalls, 2);

    // No ExecutionContext: stale refresh is awaited synchronously instead of being dropped.
    nowMs += 1_000;
    version = 3;
    res = await serveWithEdgeCache(makeHelperCtx(), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    assert.deepEqual(await res.json(), { version: 2 });
    assert.equal(originCalls, 3);
    assert.equal(fakeCache.stored(key).headers.get(EDGE_CACHE_STORED_AT_HEADER), String(nowMs));

    res = await serveWithEdgeCache(makeHelperCtx(), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    assert.deepEqual(await res.json(), { version: 3 });
  });

  it('serves stale-if-error during the extra grace window and propagates origin failures after full expiry', async () => {
    const key = buildEdgeCacheKey({ path: '/api/stale-if-error' });
    const policy = { freshMs: 1_000, staleMs: 2_000, staleIfErrorMs: 3_000 };
    let nowMs = 1_000;
    let mode = 'ok';
    let version = 1;
    const origin = async () => {
      if (mode === 'throw') throw new Error('origin down');
      if (mode === '500') {
        return jsonResponse({ success: false, error: 'boom' }, { status: 500 });
      }
      if (mode === '400') return jsonResponse({ success: false, error: 'bad' }, { status: 400 });
      if (mode === 'html') {
        return new Response('<html>oops</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (mode === 'no-store') {
        return jsonResponse({ version }, { headers: { 'Cache-Control': 'no-store' } });
      }
      return jsonResponse({ version });
    };
    const options = { key, policy, origin, now: () => nowMs };
    const ctx = makeHelperCtx();

    let res = await serveWithEdgeCache(ctx, options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { version: 1 });
    const initialPutCount = fakeCache.putCalls;

    // Age 3_500ms: past fresh+stale (3_000ms), inside stale-if-error grace (6_000ms).
    nowMs = 1_000 + 3_500;
    for (const failingMode of ['throw', '500', 'html', 'no-store']) {
      mode = failingMode;
      res = await serveWithEdgeCache(ctx, options);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
      assert.deepEqual(await res.json(), { version: 1 });
      assert.equal(fakeCache.putCalls, initialPutCount);
    }

    // Non-5xx client errors are not masked by stale data.
    mode = '400';
    res = await serveWithEdgeCache(ctx, options);
    assert.equal(res.status, 400);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { success: false, error: 'bad' });

    // Successful synchronous revalidation replaces the cached entry.
    mode = 'ok';
    version = 2;
    res = await serveWithEdgeCache(ctx, options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { version: 2 });
    assert.equal(fakeCache.putCalls, initialPutCount + 1);

    nowMs += 500;
    res = await serveWithEdgeCache(ctx, options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    assert.deepEqual(await res.json(), { version: 2 });

    // Age 6_000ms: beyond stale-if-error grace, origin failures propagate.
    nowMs = 1_000 + 3_500 + 6_000;
    mode = 'throw';
    await assert.rejects(() => serveWithEdgeCache(ctx, options), /origin down/);

    mode = '500';
    res = await serveWithEdgeCache(ctx, options);
    assert.equal(res.status, 500);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { success: false, error: 'boom' });
    assert.equal(fakeCache.putCalls, initialPutCount + 1);

    mode = 'ok';
    version = 3;
    res = await serveWithEdgeCache(ctx, options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { version: 3 });
    assert.equal(fakeCache.putCalls, initialPutCount + 2);
  });

  it('keeps stale entries on failed refresh and blocks in-flight refreshes from repopulating invalidated keys', async () => {
    const key = buildEdgeCacheKey({ path: '/api/races' });
    const policy = { freshMs: 1_000, staleMs: 2_000, staleIfErrorMs: 3_000 };
    let nowMs = 5_000;
    let mode = 'ok';
    let version = 1;
    let originCalls = 0;
    let releaseRefresh = null;
    let blockNext = false;
    const origin = async () => {
      originCalls += 1;
      if (blockNext) {
        await new Promise((resolve) => {
          releaseRefresh = resolve;
        });
      }
      if (mode === 'throw') throw new Error('refresh failed');
      return jsonResponse({ version });
    };
    const options = { key, policy, origin, now: () => nowMs };
    const exec = createExecutionContext();

    let res = await serveWithEdgeCache(makeHelperCtx(exec), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { version: 1 });

    // Failed background refresh keeps the cached stale entry.
    nowMs = 6_500;
    mode = 'throw';
    res = await serveWithEdgeCache(makeHelperCtx(exec), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    assert.deepEqual(await res.json(), { version: 1 });
    await exec.flush();
    assert.equal(fakeCache.stored(key).headers.get(EDGE_CACHE_STORED_AT_HEADER), '5000');
    res = await serveWithEdgeCache(makeHelperCtx(exec), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    await exec.flush();

    // Start a background refresh and hold it open while invalidating the key.
    mode = 'ok';
    version = 2;
    blockNext = true;
    nowMs = 7_000;
    res = await serveWithEdgeCache(makeHelperCtx(exec), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    assert.deepEqual(await res.json(), { version: 1 });
    for (let i = 0; i < 20 && !releaseRefresh; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(releaseRefresh);
    assert.equal(originCalls, 4);

    await invalidateEdgeCacheKeys([key]);
    assert.equal(fakeCache.stored(key), null);

    releaseRefresh();
    await exec.flush();
    // Generation guard prevents the stale in-flight refresh from writing back.
    assert.equal(fakeCache.stored(key), null);

    blockNext = false;
    res = await serveWithEdgeCache(makeHelperCtx(exec), options);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { version: 2 });
    assert.equal(originCalls, 5);
  });

  it('falls back to origin with BYPASS when Cache API is unavailable and tolerates cache errors', async () => {
    const policy = TODOS_EDGE_CACHE_POLICY;
    const key = buildEdgeCacheKey({ path: '/api/fallback' });
    const ctx = makeHelperCtx();
    let calls = 0;
    const origin = async () => {
      calls += 1;
      return jsonResponse({ calls }, { headers: { 'Cache-Control': 'public, max-age=60' } });
    };

    delete globalThis.caches;
    let res = await serveWithEdgeCache(ctx, { key, policy, origin, now: () => TEST_START_MS });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'BYPASS');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get(EDGE_CACHE_STORED_AT_HEADER), null);
    assert.deepEqual(await res.json(), { calls: 1 });
    res = await serveWithEdgeCache(ctx, { key, policy, origin, now: () => TEST_START_MS });
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'BYPASS');
    assert.deepEqual(await res.json(), { calls: 2 });
    await assert.doesNotReject(() => invalidateTodosCache());

    globalThis.caches = { default: fakeCache };
    fakeCache.failMatch = true;
    fakeCache.failPut = true;
    res = await serveWithEdgeCache(ctx, { key, policy, origin, now: () => TEST_START_MS });
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await res.json(), { calls: 3 });
    assert.equal(fakeCache.stored(key), null);

    fakeCache.failMatch = false;
    res = await serveWithEdgeCache(ctx, { key, policy, origin, now: () => TEST_START_MS });
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.deepEqual(await res.json(), { calls: 4 });
    assert.equal(fakeCache.stored(key), null);

    fakeCache.failDelete = true;
    await assert.doesNotReject(() => invalidateEdgeCacheKeys([key]));
  });

  it('caches GET /api/todos, serves SWR with stale-if-error fallback, and invalidates after POST /api/todos', async () => {
    const token = await createAdminToken();
    const exec = createExecutionContext();
    const url = 'https://morrow.test/api/todos';

    let res = await app.fetch(new Request(url, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get(EDGE_CACHE_STORED_AT_HEADER), null);
    const missJson = await res.json();
    assert.equal(missJson.success, true);
    assert.deepEqual(missJson.data, {});
    assert.equal(typeof missJson.updatedAt, 'string');
    assert.ok(missJson.updatedAt.length > 0);

    const cached = fakeCache.stored(todosCacheKey());
    assert.ok(cached);
    assert.equal(cached.headers.get(EDGE_CACHE_STORED_AT_HEADER), String(TEST_START_MS));
    assert.equal(cached.headers.get('Cache-Control'), 'public, max-age=320, s-maxage=320');

    // Fresh HIT ignores query params and never reads the todos table from D1.
    db.resetCounters();
    res = await app.fetch(new Request(`${url}?ignored=1&utm_source=test`, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    const hitJson = await res.json();
    assert.equal(hitJson.success, true);
    assert.deepEqual(hitJson.data, {});
    assert.equal(hitJson.updatedAt, missJson.updatedAt);
    assert.ok(
      !db.readSql.some((sql) => /\bFROM\s+todos\b/i.test(sql)),
      'cache HIT must only perform session auth reads, not load todos'
    );

    const saveRes = await app.fetch(
      new Request(url, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify(todoPayload('[考試] 快取失效測試')),
      }),
      env,
      exec
    );
    assert.equal(saveRes.status, 200);
    assert.equal(fakeCache.stored(todosCacheKey()), null);

    res = await app.fetch(new Request(url, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    let json = await res.json();
    assert.equal(json.data['w1_1-1'][0].text, '[考試] 快取失效測試');
    assert.equal(json.data['w1_1-1'][0].author.userId, 'U_EDGE_ADMIN');

    // Stale window: mutate D1 behind the cache and verify background refresh.
    mock.timers.tick(TODOS_EDGE_CACHE_POLICY.freshMs);
    db.tables.todos.set(
      'all',
      JSON.stringify({
        'w1_1-1': [
          {
            text: '[考試] 背景更新',
            category: 'exam',
            done: false,
            createdAt: '2026-09-01T01:00:00.000Z',
            author: {
              userId: 'U_OTHER',
              name: 'Other',
              displayName: 'Other',
              pictureUrl: '',
              seatNumber: null,
            },
          },
        ],
      })
    );

    const staleExec = createExecutionContext();
    res = await app.fetch(new Request(url, { headers: authHeaders(token) }), env, staleExec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    json = await res.json();
    assert.equal(json.data['w1_1-1'][0].text, '[考試] 快取失效測試');
    assert.equal(staleExec.pendingCount, 1);
    await staleExec.flush();

    res = await app.fetch(new Request(url, { headers: authHeaders(token) }), env, staleExec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    json = await res.json();
    assert.equal(json.data['w1_1-1'][0].text, '[考試] 背景更新');

    // Stale-if-error grace window: origin DB failure serves the cached stale copy.
    mock.timers.tick(
      TODOS_EDGE_CACHE_POLICY.freshMs + TODOS_EDGE_CACHE_POLICY.staleMs + 1_000
    );
    const brokenEnv = {
      ...env,
      DB: {
        prepare(sql) {
          if (/FROM\s+todos\b/i.test(sql)) throw new Error('D1 unavailable');
          return db.prepare(sql);
        },
        batch: (statements) => db.batch(statements),
        exec: (sql) => db.exec(sql),
      },
    };
    res = await app.fetch(
      new Request(url, { headers: authHeaders(token) }),
      brokenEnv,
      exec
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    json = await res.json();
    assert.equal(json.data['w1_1-1'][0].text, '[考試] 背景更新');
  });

  it('honors /api/todos HIT/STALE without an ExecutionContext and falls back to BYPASS without caches', async () => {
    const token = await createAdminToken();
    const url = 'https://morrow.test/api/todos';
    const saveRes = await app.fetch(
      new Request(url, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify(todoPayload('[考試] 無執行環境')),
      }),
      env
    );
    assert.equal(saveRes.status, 200);

    let res = await app.fetch(new Request(url, { headers: authHeaders(token) }), env);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    assert.equal((await res.json()).data['w1_1-1'][0].text, '[考試] 無執行環境');

    mock.timers.tick(TODOS_EDGE_CACHE_POLICY.freshMs);
    db.tables.todos.set(
      'all',
      JSON.stringify({
        'w1_1-1': [
          {
            text: '[考試] 同步刷新',
            category: 'exam',
            done: false,
            createdAt: '2026-09-01T01:00:00.000Z',
            author: {
              userId: 'U_OTHER',
              name: 'Other',
              displayName: 'Other',
              pictureUrl: '',
              seatNumber: null,
            },
          },
        ],
      })
    );

    res = await app.fetch(new Request(url, { headers: authHeaders(token) }), env);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'STALE');
    assert.equal((await res.json()).data['w1_1-1'][0].text, '[考試] 無執行環境');

    res = await app.fetch(new Request(url, { headers: authHeaders(token) }), env);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    assert.equal((await res.json()).data['w1_1-1'][0].text, '[考試] 同步刷新');

    delete globalThis.caches;
    res = await app.fetch(new Request(url, { headers: authHeaders(token) }), env);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'BYPASS');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal((await res.json()).data['w1_1-1'][0].text, '[考試] 同步刷新');
  });

  it('caches /api/duties/today by resolved date key and invalidates on reminder and user mutations', async () => {
    const token = await createAdminToken();
    const exec = createExecutionContext();
    const baseUrl = 'https://morrow.test/api/duties/today';

    let res = await app.fetch(new Request(baseUrl, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    let json = await res.json();
    assert.equal(json.dateKey, '2026-09-01');
    assert.deepEqual(json.data, []);
    assert.ok(fakeCache.stored(dutiesTodayCacheKey('2026-09-01')));

    // Tracking query params do not fragment the cache key.
    db.resetCounters();
    res = await app.fetch(new Request(`${baseUrl}?utm_source=line&foo=bar`, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    json = await res.json();
    assert.equal(json.dateKey, '2026-09-01');
    assert.ok(
      !db.readSql.some((sql) => /\bFROM\s+(?:seat_reminders|settings)\b/i.test(sql)),
      'cache HIT must only perform session auth reads, not load duties'
    );

    // Creating a reminder invalidates today's cached duties.
    const createRes = await app.fetch(
      new Request('https://morrow.test/api/seat-reminders', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          title: '值日生',
          content: '擦黑板',
          mode: 'order',
          count_per_time: 1,
          seat_min: 1,
          seat_max: 5,
          exclude_seats: '',
          schedule_time: '07:30',
          schedule_days: '0,1,2,3,4,5,6',
          send_format: 'text',
          is_active: true,
          next_seat: 2,
        }),
      }),
      env,
      exec
    );
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()).data;
    assert.equal(created.title, '值日生');
    assert.equal(fakeCache.stored(dutiesTodayCacheKey('2026-09-01')), null);

    res = await app.fetch(new Request(baseUrl, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    json = await res.json();
    assert.equal(json.data.length, 1);
    assert.equal(json.data[0].title, '值日生');
    assert.equal(json.data[0].assignedList[0].seatNumber, 2);

    // Explicit ?date= uses its own cache key.
    res = await app.fetch(new Request(`${baseUrl}?date=2026-09-02`, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    json = await res.json();
    assert.equal(json.dateKey, '2026-09-02');
    assert.ok(fakeCache.stored(dutiesTodayCacheKey('2026-09-02')));

    // Updating the reminder invalidates today plus recently served explicit dates.
    const updateRes = await app.fetch(
      new Request(`https://morrow.test/api/seat-reminders/${created.id}`, {
        method: 'PUT',
        headers: authHeaders(token),
        body: JSON.stringify({ title: '新值日生' }),
      }),
      env,
      exec
    );
    assert.equal(updateRes.status, 200);
    assert.equal(fakeCache.stored(dutiesTodayCacheKey('2026-09-01')), null);
    assert.equal(fakeCache.stored(dutiesTodayCacheKey('2026-09-02')), null);

    res = await app.fetch(new Request(`${baseUrl}?date=2026-09-02`, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    json = await res.json();
    assert.equal(json.data[0].title, '新值日生');

    // Admin user profile changes invalidate cached duty labels too.
    // On 2026-09-02 (one scheduled day after 2026-09-01 where next_seat=2), order mode predicts seat 3.
    const userRes = await app.fetch(
      new Request('https://morrow.test/api/users/U_EDGE_MEMBER', {
        method: 'PUT',
        headers: authHeaders(token),
        body: JSON.stringify({ displayName: '小明', seatNumber: 3 }),
      }),
      env,
      exec
    );
    assert.equal(userRes.status, 200);
    assert.equal(fakeCache.stored(dutiesTodayCacheKey('2026-09-02')), null);

    res = await app.fetch(new Request(`${baseUrl}?date=2026-09-02`, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    json = await res.json();
    assert.equal(json.data[0].assignedList[0].label, '3 號 (小明)');
    assert.equal(json.data[0].assignedList[0].displayName, '小明');
  });

  it('rejects invalid duty dates before touching the cache and rotates the default key at Taipei midnight', async () => {
    const token = await createAdminToken();
    const exec = createExecutionContext();
    const baseUrl = 'https://morrow.test/api/duties/today';

    mock.timers.tick(Date.UTC(2026, 8, 1, 15, 59, 50) - Date.now()); // 23:59:50 Asia/Taipei

    const matchCallsBefore = fakeCache.matchCalls;
    let res = await app.fetch(
      new Request(`${baseUrl}?date=not-a-date`, { headers: authHeaders(token) }),
      env,
      exec
    );
    assert.equal(res.status, 400);
    let json = await res.json();
    assert.equal(json.code, 'VALIDATION_ERROR');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), null);
    assert.equal(fakeCache.matchCalls, matchCallsBefore);

    res = await app.fetch(new Request(baseUrl, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    json = await res.json();
    assert.equal(json.dateKey, '2026-09-01');
    const sep1Key = dutiesTodayCacheKey('2026-09-01');

    mock.timers.tick(15_000); // 00:00:05 Asia/Taipei on 2026-09-02
    res = await app.fetch(new Request(baseUrl, { headers: authHeaders(token) }), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    json = await res.json();
    assert.equal(json.dateKey, '2026-09-02');
    assert.ok(fakeCache.stored(dutiesTodayCacheKey('2026-09-02')));
    const sep1Entry = fakeCache.stored(sep1Key);
    assert.ok(sep1Entry);
    assert.equal(
      sep1Entry.headers.get(EDGE_CACHE_STORED_AT_HEADER),
      String(Date.UTC(2026, 8, 1, 15, 59, 50))
    );
  });

  it('caches GET /api/public-config with a longer policy and invalidates after POST /api/settings', async () => {
    const token = await createAdminToken();
    const exec = createExecutionContext();
    const url = 'https://morrow.test/api/public-config';

    let res = await app.fetch(new Request(url), env, exec);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    let json = await res.json();
    assert.equal(json.data.weatherLocation, '臺北市');
    assert.equal(json.data.weatherEnabled, true);

    const stored = fakeCache.stored(publicConfigCacheKey());
    assert.ok(stored);
    assert.equal(stored.headers.get('Cache-Control'), 'public, max-age=900, s-maxage=900');
    assert.equal(stored.headers.get(EDGE_CACHE_STORED_AT_HEADER), String(TEST_START_MS));

    db.resetCounters();
    res = await app.fetch(new Request(url), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'HIT');
    json = await res.json();
    assert.equal(json.data.weatherLocation, '臺北市');
    assert.equal(db.reads, 0);

    const settingsRes = await app.fetch(
      new Request('https://morrow.test/api/settings', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ weather_location: '新北市', weather_enabled: false }),
      }),
      env,
      exec
    );
    assert.equal(settingsRes.status, 200);
    assert.equal(fakeCache.stored(publicConfigCacheKey()), null);

    res = await app.fetch(new Request(url), env, exec);
    assert.equal(res.headers.get(EDGE_CACHE_STATUS_HEADER), 'MISS');
    json = await res.json();
    assert.equal(json.data.weatherLocation, '新北市');
    assert.equal(json.data.weatherEnabled, false);
  });
});
