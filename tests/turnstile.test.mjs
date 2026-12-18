import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../worker/src/index.ts';
import { verifyTurnstileToken } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { invalidateSettingsCache } from '../worker/src/db/repositories.ts';
import { loadTurnstileSdk, TURNSTILE_SDK } from '../web/src/lib/turnstile.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

describe('Cloudflare Turnstile rendering & verification', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    invalidateSettingsCache();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    delete globalThis.window;
    delete globalThis.document;
  });

  it('allows Turnstile script/frame origins in CSP while keeping strict headers', async () => {
    const app = createApp();
    const env = { DB: new InMemoryD1Database() };
    const res = await app.fetch(new Request('https://morrow.test/health'), env);

    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    assert.match(csp, /script-src[^;]*https:\/\/challenges\.cloudflare\.com/);
    assert.match(csp, /frame-src[^;]*https:\/\/challenges\.cloudflare\.com/);
    assert.match(csp, /font-src 'self' data:/);
  });

  it('verifies Turnstile tokens server-side and fails closed', async () => {
    const env = {
      CLOUDFLARE_TURNSTILE_SECRET_KEY: 'unit-test-turnstile-secret-fixture',
      ENVIRONMENT: 'production',
    };
    let captured = null;
    globalThis.fetch = async (url, init) => {
      captured = { url: String(url), body: String(init?.body ?? ''), method: init?.method };
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const ok = await verifyTurnstileToken(env, 'token-fixture-123', '203.0.113.10');
    assert.equal(ok.success, true);
    assert.equal(captured.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(captured.method, 'POST');
    assert.match(captured.body, /response=token-fixture-123/);
    assert.match(captured.body, /remoteip=203\.0\.113\.10/);
    assert.match(captured.body, /secret=/);

    const missing = await verifyTurnstileToken(env, '   ', null);
    assert.equal(missing.success, false);

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    assert.equal((await verifyTurnstileToken(env, 'bad-token', null)).success, false);

    globalThis.fetch = async () => new Response('unavailable', { status: 503 });
    assert.equal((await verifyTurnstileToken(env, 'token-fixture-123', null)).success, false);

    assert.equal(
      (await verifyTurnstileToken({ ENVIRONMENT: 'production' }, undefined, null)).success,
      false
    );
    assert.equal(
      (await verifyTurnstileToken({ ENVIRONMENT: 'development' }, undefined, null)).success,
      true
    );
  });

  it('loads the SDK once and resets on timeout or script error so retry works', async () => {
    let scripts = [];
    const makeScript = () => {
      const listeners = new Map();
      const script = {
        dataset: {},
        src: '',
        async: false,
        removed: false,
        addEventListener(type, fn) {
          listeners.set(type, fn);
        },
        removeEventListener(type, fn) {
          if (listeners.get(type) === fn) listeners.delete(type);
        },
        emit(type) {
          listeners.get(type)?.();
        },
        remove() {
          script.removed = true;
          scripts = scripts.filter((s) => s !== script);
        },
      };
      return script;
    };

    globalThis.window = {
      turnstile: undefined,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
    };
    globalThis.document = {
      querySelector(selector) {
        return selector.includes(TURNSTILE_SDK) ? (scripts[0] ?? null) : null;
      },
      createElement(tag) {
        assert.equal(tag, 'script');
        return makeScript();
      },
      head: {
        appendChild(node) {
          scripts.push(node);
        },
      },
    };

    // Script error removes the failed tag and rejects the cached promise.
    const failedLoad = loadTurnstileSdk(500);
    const firstScript = scripts[0];
    assert.ok(firstScript);
    assert.equal(firstScript.src, TURNSTILE_SDK);
    firstScript.emit('error');
    await assert.rejects(failedLoad, /turnstile_script_error/);
    assert.equal(firstScript.removed, true);
    assert.equal(scripts.length, 0);

    // Retry creates a fresh script (not stuck on the previous failed promise).
    const retryLoad = loadTurnstileSdk(500);
    const secondScript = scripts[0];
    assert.ok(secondScript);
    assert.notEqual(secondScript, firstScript);
    const sdk = { render() {}, reset() {}, remove() {} };
    globalThis.window.turnstile = sdk;
    secondScript.emit('load');
    assert.equal(await retryLoad, sdk);
    assert.equal(secondScript.dataset.morrowTurnstile, 'loaded');

    // Subsequent calls reuse window.turnstile without appending another script.
    assert.equal(await loadTurnstileSdk(500), sdk);
    assert.equal(scripts.length, 1);

    // Timeout also clears the promise after removing its script tag.
    globalThis.window.turnstile = undefined;
    scripts = [];
    const timedOut = loadTurnstileSdk(10);
    const timedOutScript = scripts[0];
    assert.ok(timedOutScript);
    await assert.rejects(timedOut, /turnstile_timeout/);
    assert.equal(timedOutScript.removed, true);
    globalThis.window.turnstile = sdk;
    assert.equal(await loadTurnstileSdk(10), sdk);
  });

  it('keeps the Mo widget lifecycle, cleanup, retry and token handling wired up', () => {
    const moPaste = readFileSync(
      resolve(REPO_ROOT, 'web/src/components/MoPaste.tsx'),
      'utf8'
    );
    // Widget effect must depend on the mounted container (siteKey/widgetVisible),
    // not just auth/user state, so SPA remounts with a cached window.turnstile render.
    assert.match(moPaste, /\}, \[widgetVisible, siteKey, userId, widgetAttempt\]\);/);
    assert.doesNotMatch(moPaste, /widgetId\.current\) return;/);
    assert.match(moPaste, /loadTurnstileSdk\(\)/);
    assert.match(moPaste, /window\.turnstile\.remove\(id\)/);
    assert.match(moPaste, /container\.textContent = '';/);
    assert.match(moPaste, /'error-callback'/);
    assert.match(moPaste, /'expired-callback'/);
    assert.match(moPaste, /setWidgetAttempt\(\(n\) => n \+ 1\)/);
    assert.match(moPaste, /重新驗證/);
    assert.match(moPaste, /turnstileToken: token \|\| undefined/);

    const auth = readFileSync(resolve(REPO_ROOT, 'web/src/lib/auth.ts'), 'utf8');
    assert.match(auth, /configPromise = null;/);
  });
});
