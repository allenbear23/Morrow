import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import workerApp from '../worker/src/index.ts';
import {
  BRIDGE_KEEPALIVE_CRON,
  pingBridgeHealth,
} from '../worker/src/services/bridgeKeepAlive.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

const BRIDGE_URL = 'https://bridge.example.test';

describe('bridge keep-alive cron', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = origFetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('exposes the every-10-minutes cron expression', () => {
    assert.equal(BRIDGE_KEEPALIVE_CRON, '*/10 * * * *');
  });

  it('registers the Sun-Fri main cron and the keep-alive cron in wrangler.toml', () => {
    const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
    const match = /^\s*crons\s*=\s*(\[[^\]]*\])/m.exec(toml);
    assert.ok(match, 'wrangler.toml must declare a crons array');
    const crons = JSON.parse(match[1]);
    // Keep-alive must use the exact constant the scheduled handler compares.
    assert.ok(
      crons.includes(BRIDGE_KEEPALIVE_CRON),
      `crons must include ${BRIDGE_KEEPALIVE_CRON}, got ${JSON.stringify(crons)}`
    );
    // Cloudflare weekdays are 1=SUN..7=SAT (0 is invalid), so use SUN-FRI to
    // cover Monday 00:00 Taipei; a Linux-style 0-5 is rejected by CF.
    assert.ok(
      crons.includes('*/15 * * * SUN-FRI'),
      `crons must include '*/15 * * * SUN-FRI', got ${JSON.stringify(crons)}`
    );
    assert.equal(crons.length, 2, 'Cloudflare Free budget keeps exactly two crons');
  });

  it('pings /health without Authorization and returns true on 2xx', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response('ok', { status: 200 });
    };

    const ok = await pingBridgeHealth({ SECONDARY_BOT_URL: BRIDGE_URL });
    assert.equal(ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${BRIDGE_URL}/health`);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.redirect, 'manual');
    assert.equal(calls[0].init.credentials, 'omit');
    assert.ok(calls[0].init.signal instanceof AbortSignal);

    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('cookie'), null);
  });

  it('returns false for non-2xx responses without throwing', async () => {
    globalThis.fetch = async () => new Response('down', { status: 503 });
    assert.equal(await pingBridgeHealth({ SECONDARY_BOT_URL: BRIDGE_URL }), false);
  });

  it('treats a 3xx redirect response as unhealthy (never follows redirects)', async () => {
    globalThis.fetch = async () =>
      new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } });
    assert.equal(await pingBridgeHealth({ SECONDARY_BOT_URL: BRIDGE_URL }), false);
  });

  it('never uses redirect:"error" (Cloudflare Workers rejects it without a compat flag)', () => {
    const src = readFileSync(
      new URL('../worker/src/services/bridgeKeepAlive.ts', import.meta.url),
      'utf8'
    );
    assert.equal(
      /redirect\s*:\s*['"]error['"]/.test(src),
      false,
      'Workers throws TypeError for redirect:"error"; use "manual" instead'
    );
  });

  it('returns false when fetch rejects', async () => {
    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    assert.equal(await pingBridgeHealth({ SECONDARY_BOT_URL: BRIDGE_URL }), false);
  });

  it('aborts on timeout and returns false', async () => {
    let sawSignal = false;
    globalThis.fetch = async (_url, init) => {
      sawSignal = Boolean(init?.signal);
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    };

    const startedAt = Date.now();
    const ok = await pingBridgeHealth({ SECONDARY_BOT_URL: BRIDGE_URL }, 20);
    assert.equal(ok, false);
    assert.equal(sawSignal, true);
    assert.ok(Date.now() - startedAt < 2000, 'timeout should resolve promptly');
  });

  it('returns false without fetching when the bridge URL is missing or invalid', async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response('', { status: 200 });
    };

    assert.equal(await pingBridgeHealth({}), false);
    assert.equal(await pingBridgeHealth({ SECONDARY_BOT_URL: '' }), false);
    assert.equal(await pingBridgeHealth({ SECONDARY_BOT_URL: 'not a url' }), false);
    assert.equal(await pingBridgeHealth({ SECONDARY_BOT_URL: 'http://bridge.example.test' }), false);
    assert.equal(fetchCalls, 0);
  });

  it('dispatches the health ping from the scheduled handler for the keep-alive cron', async () => {
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return new Response('', { status: 200 });
    };

    const pending = [];
    await workerApp.scheduled(
      { cron: BRIDGE_KEEPALIVE_CRON, scheduledTime: Date.now(), type: 'scheduled' },
      { SECONDARY_BOT_URL: BRIDGE_URL },
      {
        waitUntil: (promise) => pending.push(promise),
        passThroughOnException: () => {},
      }
    );

    assert.equal(pending.length, 1);
    await Promise.all(pending);
    assert.deepEqual(calls, [`${BRIDGE_URL}/health`]);
  });

  it('keeps the existing 15-minute cron on the main dispatcher (no bridge ping)', async () => {
    globalThis.fetch = async () => {
      throw new Error('bridge must not be pinged by the main cron');
    };
    const db = new InMemoryD1Database();
    const pending = [];

    // 2026-12-19 is a Saturday in Taipei time, so runScheduledCron exits before D1.
    await workerApp.scheduled(
      {
        cron: '*/15 * * * SUN-FRI',
        scheduledTime: Date.UTC(2026, 11, 19, 0, 0),
        type: 'scheduled',
      },
      { DB: db, SECONDARY_BOT_URL: BRIDGE_URL },
      {
        waitUntil: (promise) => pending.push(promise),
        passThroughOnException: () => {},
      }
    );

    assert.equal(pending.length, 1);
    await Promise.all(pending);
    assert.equal(db.reads, 0);
    assert.equal(db.writes, 0);
  });
});
