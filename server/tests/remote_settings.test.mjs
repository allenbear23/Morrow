import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(testDir, '..', 'config.js');
const REMOTE_TOKEN = 'unit-test-remote-token';
const ENV_KEYS = [
  'BRIDGE_REMOTE_SETTINGS_URL',
  'BRIDGE_REMOTE_SETTINGS_TOKEN',
  'SECONDARY_BOT_SETTINGS_PATH',
  'SECONDARY_BOT_DB_PATH',
];

const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
const originalLog = console.log;

let tmpDir;
let server;
let remoteBaseUrl;
let requests = [];
let remoteStore = new Map();
let remoteFailure = null;
// Per-method/per-key overrides, e.g. 'PUT:secondary_bot_token' -> { status, body }.
let remoteRules = new Map();

function resetRequestState() {
  requests = [];
  remoteStore = new Map();
  remoteFailure = null;
  remoteRules = new Map();
}

function setEnv(values) {
  for (const key of ENV_KEYS) {
    const value = values[key];
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
}

function loadConfig() {
  delete require.cache[require.resolve(CONFIG_PATH)];
  return require(CONFIG_PATH);
}

function tempPaths(name) {
  return {
    SECONDARY_BOT_SETTINGS_PATH: path.join(tmpDir, `${name}.settings.json`),
    SECONDARY_BOT_DB_PATH: path.join(tmpDir, `${name}.sqlite`),
  };
}

function localEnv(name) {
  const paths = tempPaths(name);
  setEnv({
    BRIDGE_REMOTE_SETTINGS_URL: null,
    BRIDGE_REMOTE_SETTINGS_TOKEN: null,
    ...paths,
  });
  return paths;
}

function remoteEnv(name) {
  const paths = tempPaths(name);
  setEnv({
    BRIDGE_REMOTE_SETTINGS_URL: remoteBaseUrl,
    BRIDGE_REMOTE_SETTINGS_TOKEN: REMOTE_TOKEN,
    ...paths,
  });
  return paths;
}

function captureWarnings() {
  const warnings = [];
  console.warn = (...args) => {
    warnings.push(args.map((arg) => String(arg)).join(' '));
  };
  return {
    warnings,
    restore() {
      console.warn = originalWarn;
    },
  };
}

function captureLogs() {
  const logs = [];
  console.log = (...args) => {
    logs.push(args.map((arg) => String(arg)).join(' '));
  };
  return {
    logs,
    restore() {
      console.log = originalLog;
    },
  };
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

describe('server/config.js remote settings bridge', () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-remote-settings-'));
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        const record = {
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization ?? null,
          accept: req.headers.accept ?? null,
          contentType: req.headers['content-type'] ?? null,
          body: null,
        };
        try {
          record.body = bodyText ? JSON.parse(bodyText) : null;
        } catch {
          record.body = bodyText;
        }
        requests.push(record);

        if (remoteFailure) {
          sendJson(res, remoteFailure.status ?? 500, { success: false, error: 'simulated failure' });
          return;
        }

        const match = /^\/api\/internal\/bridge-settings\/([^/?#]+)$/.exec(req.url ?? '');
        if (!match) {
          sendJson(res, 404, { success: false, error: 'not found' });
          return;
        }
        const key = decodeURIComponent(match[1]);
        const value = remoteStore.has(key) ? remoteStore.get(key) : null;

        const rule =
          remoteRules.get(`${req.method}:${key}`) ??
          remoteRules.get(`*:${key}`) ??
          remoteRules.get(`${req.method}:*`);
        if (rule) {
          if (rule.stallBody === true) {
            // Send error headers, then never finish the JSON body: the client
            // must abort within REMOTE_TIMEOUT_MS even while parsing the body.
            res.statusCode = rule.status ?? 500;
            res.setHeader('Content-Type', 'application/json');
            if (typeof res.flushHeaders === 'function') res.flushHeaders();
            return;
          }
          if (typeof rule.raw === 'string') {
            res.statusCode = rule.status ?? 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(rule.raw);
            return;
          }
          sendJson(res, rule.status ?? 500, rule.body ?? { success: false, error: 'simulated failure' });
          return;
        }

        if (req.method === 'GET') {
          sendJson(res, 200, { success: true, data: { key, value } });
          return;
        }
        if (req.method === 'PUT') {
          const body = record.body && typeof record.body === 'object' ? record.body : {};
          const nextValue = body.value == null ? '' : String(body.value);
          remoteStore.set(key, nextValue);
          // Mirrors the Worker PUT response, which only echoes the key.
          sendJson(res, 200, { success: true, data: { key } });
          return;
        }
        sendJson(res, 405, { success: false, error: 'method not allowed' });
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    remoteBaseUrl = `http://127.0.0.1:${server.address().port}`;
    resetRequestState();
  });

  beforeEach(() => {
    resetRequestState();
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    console.log = originalLog;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    console.log = originalLog;
  });

  after(async () => {
    if (server) {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    for (const key of ENV_KEYS) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps local-only behavior and sends no HTTP when remote env is unset', async () => {
    localEnv('local-only');
    const config = loadConfig();
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('remote fetch must not be used in local mode');
    };

    await config.setSetting('secondary_bot_token', 'local-only-token');
    assert.equal(await config.getSetting('secondary_bot_token'), 'local-only-token');
    assert.equal(fetchCalls, 0);
    assert.equal(requests.length, 0);
  });

  it('PUTs and GETs through the remote API, and reads the remote value after a restart with empty local storage', async () => {
    const payload = 'remote-persisted-payload-token';
    remoteEnv('remote-roundtrip');
    const config = loadConfig();

    await config.setSetting('secondary_bot_token', payload);

    assert.equal(requests.length, 1);
    const put = requests[0];
    assert.equal(put.method, 'PUT');
    assert.equal(
      put.url,
      `/api/internal/bridge-settings/${encodeURIComponent('secondary_bot_token')}`
    );
    assert.equal(put.authorization, `Bearer ${REMOTE_TOKEN}`);
    assert.equal(put.accept, 'application/json');
    assert.match(put.contentType ?? '', /application\/json/);
    assert.deepEqual(put.body, { value: payload });

    // Simulate a Render restart: brand-new local cache paths, remote D1 still has the value.
    const restartPaths = remoteEnv('remote-roundtrip-restart');
    const restarted = loadConfig();
    assert.equal(fs.existsSync(restartPaths.SECONDARY_BOT_DB_PATH), false);
    assert.equal(fs.existsSync(restartPaths.SECONDARY_BOT_SETTINGS_PATH), false);

    const value = await restarted.getSetting('secondary_bot_token');
    assert.equal(value, payload);

    const get = requests.find((request) => request.method === 'GET');
    assert.ok(get, 'expected a remote GET');
    assert.equal(
      get.url,
      `/api/internal/bridge-settings/${encodeURIComponent('secondary_bot_token')}`
    );
    assert.equal(get.authorization, `Bearer ${REMOTE_TOKEN}`);
    assert.equal(get.accept, 'application/json');
  });

  it('encodes setting keys in the remote URL', async () => {
    remoteEnv('remote-key-encoding');
    const config = loadConfig();
    const key = 'weird key/值?x=1';

    await config.setSetting(key, 'encoded-value');

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `/api/internal/bridge-settings/${encodeURIComponent(key)}`);
  });

  it('returns null when the remote value is null even if the local cache is stale', async () => {
    const paths = localEnv('remote-null');
    const localConfig = loadConfig();
    await localConfig.setSetting('secondary_bot_token', 'stale-local-value');

    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: remoteBaseUrl,
      BRIDGE_REMOTE_SETTINGS_TOKEN: REMOTE_TOKEN,
      ...paths,
    });
    remoteStore.set('secondary_bot_token', null);
    const config = loadConfig();

    assert.equal(await config.getSetting('secondary_bot_token'), null);
    assert.equal(requests.filter((request) => request.method === 'GET').length, 1);
  });

  it('keeps the pending local value after a failed remote write and never logs the token', async () => {
    const paths = remoteEnv('remote-failure');
    const config = loadConfig();
    remoteFailure = { status: 500 };

    const capture = captureWarnings();
    try {
      await assert.doesNotReject(config.setSetting('secondary_bot_token', 'local-cached-token'));
      assert.equal(await config.getSetting('secondary_bot_token'), 'local-cached-token');
    } finally {
      capture.restore();
    }

    assert.ok(
      capture.warnings.some((line) => line.includes('遠端設定寫入失敗，已暫存本地')),
      'expected a throttled write-failure warning'
    );
    assert.equal(
      capture.warnings.some((line) => line.includes(REMOTE_TOKEN)),
      false,
      'warnings must never include the bearer token'
    );
    // The pending local value wins without issuing a remote GET.
    assert.deepEqual(
      requests.map((request) => request.method),
      ['PUT']
    );

    // The failed remote write still landed in the local cache.
    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: null,
      BRIDGE_REMOTE_SETTINGS_TOKEN: null,
      ...paths,
    });
    const localOnly = loadConfig();
    assert.equal(await localOnly.getSetting('secondary_bot_token'), 'local-cached-token');
  });

  it('falls back to the local cache on remote read failures and never logs the token', async () => {
    const paths = localEnv('remote-read-failure');
    const localConfig = loadConfig();
    await localConfig.setSetting('secondary_bot_token', 'local-cached-token');

    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: remoteBaseUrl,
      BRIDGE_REMOTE_SETTINGS_TOKEN: REMOTE_TOKEN,
      ...paths,
    });
    remoteRules.set('GET:secondary_bot_token', { status: 500 });
    const config = loadConfig();

    const capture = captureWarnings();
    try {
      assert.equal(await config.getSetting('secondary_bot_token'), 'local-cached-token');
    } finally {
      capture.restore();
    }

    assert.ok(
      capture.warnings.some((line) => line.includes('遠端設定讀取失敗，改用本地快取')),
      'expected a throttled read-failure warning'
    );
    assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);
    assert.deepEqual(
      requests.map((request) => request.method),
      ['GET']
    );
  });

  it('does not let a stale remote GET overwrite a pending local write until a later PUT succeeds', async () => {
    remoteEnv('remote-pending-write');
    const config = loadConfig();
    remoteStore.set('secondary_bot_token', 'OLD-REMOTE');
    remoteRules.set('PUT:secondary_bot_token', { status: 500 });

    const capture = captureWarnings();
    try {
      await assert.doesNotReject(config.setSetting('secondary_bot_token', 'NEW-LOCAL'));
      assert.equal(await config.getSetting('secondary_bot_token'), 'NEW-LOCAL');
    } finally {
      capture.restore();
    }

    assert.ok(capture.warnings.some((line) => line.includes('遠端設定寫入失敗，已暫存本地')));
    assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);
    // No GET was issued: the pending local value short-circuits the stale remote value.
    assert.deepEqual(
      requests.map((request) => request.method),
      ['PUT']
    );

    // Remote recovers: a successful PUT clears the pending marker.
    remoteRules.delete('PUT:secondary_bot_token');
    await config.setSetting('secondary_bot_token', 'NEW-LOCAL');
    // Overwrite the remote store directly so the next GET can only return the
    // remote value if the pending marker was really cleared.
    remoteStore.set('secondary_bot_token', 'REMOTE-UPDATED');
    assert.equal(await config.getSetting('secondary_bot_token'), 'REMOTE-UPDATED');
    assert.deepEqual(
      requests.map((request) => request.method),
      ['PUT', 'PUT', 'GET']
    );
  });

  it('treats PUT 200 without success:true or with invalid JSON as a failed write', async () => {
    const paths = remoteEnv('remote-put-invalid');
    const config = loadConfig();
    remoteStore.set('secondary_bot_token', 'OLD-REMOTE');
    remoteRules.set('PUT:secondary_bot_token', {
      status: 200,
      body: { success: false, error: 'not stored' },
    });

    const capture = captureWarnings();
    try {
      await assert.doesNotReject(config.setSetting('secondary_bot_token', 'NEW-1'));
      assert.equal(await config.getSetting('secondary_bot_token'), 'NEW-1');

      remoteRules.set('PUT:secondary_bot_token', { status: 200, raw: 'not-json' });
      await assert.doesNotReject(config.setSetting('secondary_bot_token', 'NEW-2'));
      assert.equal(await config.getSetting('secondary_bot_token'), 'NEW-2');
    } finally {
      capture.restore();
    }

    assert.ok(
      capture.warnings.some((line) => line.includes('遠端設定寫入失敗，已暫存本地')),
      'expected a write-failure warning'
    );
    assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);

    // Both failed writes still landed in the local cache.
    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: null,
      BRIDGE_REMOTE_SETTINGS_TOKEN: null,
      ...paths,
    });
    const localOnly = loadConfig();
    assert.equal(await localOnly.getSetting('secondary_bot_token'), 'NEW-2');
  });

  it('has no pending writes and resolves flushPendingSetting immediately in local mode', async () => {
    localEnv('local-pending-api');
    const config = loadConfig();
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('remote fetch must not be used in local mode');
    };

    assert.equal(config.hasPendingSettingWrite('x'), false);
    assert.equal(await config.flushPendingSetting('x'), true);

    await config.setSetting('secondary_bot_token', 'local-only-token');
    assert.equal(config.hasPendingSettingWrite('secondary_bot_token'), false);
    assert.equal(await config.flushPendingSetting('secondary_bot_token'), true);
    assert.equal(fetchCalls, 0);
    assert.equal(requests.length, 0);
  });

  it('retries a failed secondary_bot_qr_restricted_until write via flushPendingSetting', async () => {
    remoteEnv('remote-qr-flush');
    const config = loadConfig();
    const key = 'secondary_bot_qr_restricted_until';
    const pendingValue = String(Date.now() + 15 * 60 * 1000);
    assert.equal(config.hasPendingSettingWrite(key), false);
    remoteStore.set(key, 'OLD-REMOTE');
    remoteRules.set(`PUT:${key}`, { status: 500 });

    const capture = captureWarnings();
    const logCapture = captureLogs();
    try {
      await assert.doesNotReject(config.setSetting(key, pendingValue));
      assert.equal(config.hasPendingSettingWrite(key), true);
      assert.equal(await config.getSetting(key), pendingValue);
      // The pending local value short-circuits remote GETs.
      assert.deepEqual(
        requests.map((request) => request.method),
        ['PUT']
      );

      // Remote still failing: flush reports false, keeps pending, and the
      // failure warning must never include the pending setting value.
      const realDateNow = Date.now;
      let flushFailedResult;
      try {
        // Skip the 60s write-warning throttle so the flush warning branch runs.
        Date.now = () => realDateNow() + 61_000;
        flushFailedResult = await config.flushPendingSetting(key);
      } finally {
        Date.now = realDateNow;
      }
      assert.equal(flushFailedResult, false);
      assert.equal(config.hasPendingSettingWrite(key), true);
      assert.equal(await config.getSetting(key), pendingValue);
      assert.equal(remoteStore.get(key), 'OLD-REMOTE');
      assert.ok(
        capture.warnings.some((line) => line.includes('重送遠端設定失敗')),
        'expected a flush write-failure warning'
      );
      assert.equal(
        [...capture.warnings, ...logCapture.logs].some((line) => line.includes(pendingValue)),
        false,
        'pending setting values must never be logged'
      );
      assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);

      // Remote recovers: flush writes the pending value and clears the marker.
      remoteRules.delete(`PUT:${key}`);
      assert.equal(await config.flushPendingSetting(key), true);
      assert.equal(config.hasPendingSettingWrite(key), false);
      assert.equal(remoteStore.get(key), pendingValue);
      assert.equal(await config.getSetting(key), pendingValue);
    } finally {
      capture.restore();
      logCapture.restore();
    }

    const putBodies = requests.filter((request) => request.method === 'PUT').map((request) => request.body);
    assert.equal(putBodies.length, 3);
    for (const body of putBodies) {
      assert.deepEqual(body, { value: pendingValue });
    }
    assert.equal(
      [...capture.warnings, ...logCapture.logs].some(
        (line) => line.includes(pendingValue) || line.includes(REMOTE_TOKEN)
      ),
      false
    );
  });

  it('keeps a newer pending write when an older flush succeeds mid-flight, then flushes the newest value', async () => {
    const paths = remoteEnv('remote-flush-race');
    const config = loadConfig();
    const key = 'secondary_bot_token';
    const pendingA = 'PENDING-A-VALUE-111';
    const pendingB = 'PENDING-B-VALUE-222';
    remoteStore.set(key, 'OLD-REMOTE');
    remoteRules.set(`PUT:${key}`, { status: 500 });

    const capture = captureWarnings();
    try {
      // A fails remotely and becomes the pending value.
      await assert.doesNotReject(config.setSetting(key, pendingA));
      assert.equal(config.hasPendingSettingWrite(key), true);
      assert.equal(await config.getSetting(key), pendingA);

      remoteRules.delete(`PUT:${key}`);

      // Hold the response to the first flush PUT (A) so a newer setSetting(B)
      // can fail and replace the pending value before flush(A) completes.
      let releaseGatedPut;
      const gatedPutGate = new Promise((resolve) => {
        releaseGatedPut = resolve;
      });
      let markGatedPutStarted;
      const gatedPutStarted = new Promise((resolve) => {
        markGatedPutStarted = resolve;
      });
      let putCalls = 0;
      globalThis.fetch = async (url, init) => {
        if (init && init.method === 'PUT') {
          putCalls += 1;
          if (putCalls === 1) {
            // Let the request reach the server and succeed there, but delay
            // handing the response back to config.js.
            const response = await originalFetch(url, init);
            markGatedPutStarted();
            await gatedPutGate;
            return response;
          }
        }
        return originalFetch(url, init);
      };

      const flushA = config.flushPendingSetting(key);
      await gatedPutStarted;

      // While PUT(A) is delayed, setSetting(B) is queued behind it; once A finishes,
      // B runs, fails, and records pending B. (Same-key remote PUTs are serialized.)
      remoteRules.set(`PUT:${key}`, { status: 500 });
      const setB = config.setSetting(key, pendingB);

      releaseGatedPut();
      assert.equal(await flushA, false);
      await assert.doesNotReject(setB);
      // The delayed successful PUT(A) must not clear pending B or overwrite local B.
      assert.equal(config.hasPendingSettingWrite(key), true);
      assert.equal(await config.getSetting(key), pendingB);
      assert.equal(remoteStore.get(key), pendingA);

      // Remote recovers: flushing the latest pending value (B) wins.
      remoteRules.delete(`PUT:${key}`);
      assert.equal(await config.flushPendingSetting(key), true);
      assert.equal(config.hasPendingSettingWrite(key), false);
      assert.equal(remoteStore.get(key), pendingB);
      assert.equal(await config.getSetting(key), pendingB);
    } finally {
      capture.restore();
    }

    assert.equal(
      capture.warnings.some(
        (line) => line.includes(pendingA) || line.includes(pendingB) || line.includes(REMOTE_TOKEN)
      ),
      false,
      'pending values and the bearer token must never be logged'
    );

    // The local cache also holds the latest value (B).
    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: null,
      BRIDGE_REMOTE_SETTINGS_TOKEN: null,
      ...paths,
    });
    const localOnly = loadConfig();
    assert.equal(await localOnly.getSetting(key), pendingB);
  });

  it('does not let an older successful setSetting clear a newer failed pending value', async () => {
    const paths = remoteEnv('remote-set-race');
    const config = loadConfig();
    const key = 'secondary_bot_token';
    const valueA = 'INFLIGHT-A-VALUE-111';
    const valueB = 'FAILED-B-VALUE-222';
    remoteStore.set(key, 'OLD-REMOTE');

    // Let PUT(A) reach the server and succeed there, but delay its response.
    let releaseGatedPut;
    const gatedPutGate = new Promise((resolve) => {
      releaseGatedPut = resolve;
    });
    let markGatedPutStarted;
    const gatedPutStarted = new Promise((resolve) => {
      markGatedPutStarted = resolve;
    });
    let putCalls = 0;
    globalThis.fetch = async (url, init) => {
      if (init && init.method === 'PUT') {
        putCalls += 1;
        if (putCalls === 1) {
          const response = await originalFetch(url, init);
          markGatedPutStarted();
          await gatedPutGate;
          return response;
        }
      }
      return originalFetch(url, init);
    };

    const capture = captureWarnings();
    try {
      const setA = config.setSetting(key, valueA);
      await gatedPutStarted;
      assert.equal(remoteStore.get(key), valueA);

      // While A's response is delayed, B is queued behind it and fails once it runs.
      remoteRules.set(`PUT:${key}`, { status: 500 });
      const setB = config.setSetting(key, valueB);

      releaseGatedPut();
      await assert.doesNotReject(setA);
      await assert.doesNotReject(setB);
      // A's completion must not clear pending B or write A over local B.
      assert.equal(config.hasPendingSettingWrite(key), true);
      assert.equal(await config.getSetting(key), valueB);
      assert.equal(remoteStore.get(key), valueA);

      // B still flushes and becomes the remote value.
      remoteRules.delete(`PUT:${key}`);
      assert.equal(await config.flushPendingSetting(key), true);
      assert.equal(config.hasPendingSettingWrite(key), false);
      assert.equal(remoteStore.get(key), valueB);
      assert.equal(await config.getSetting(key), valueB);
    } finally {
      capture.restore();
    }

    assert.equal(
      capture.warnings.some(
        (line) => line.includes(valueA) || line.includes(valueB) || line.includes(REMOTE_TOKEN)
      ),
      false,
      'pending values and the bearer token must never be logged'
    );

    // The local cache holds the newer value (B), not the late older success (A).
    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: null,
      BRIDGE_REMOTE_SETTINGS_TOKEN: null,
      ...paths,
    });
    const localOnly = loadConfig();
    assert.equal(await localOnly.getSetting(key), valueB);
  });

  it('serializes same-key writes so a stale flush cannot overwrite a newer successful set', async () => {
    const paths = remoteEnv('remote-flush-then-set-success');
    const config = loadConfig();
    const key = 'secondary_bot_token';
    const pendingA = 'STALE-PENDING-A-111';
    const newerB = 'NEWER-B-222';
    remoteStore.set(key, 'OLD-REMOTE');
    remoteRules.set(`PUT:${key}`, { status: 500 });

    const capture = captureWarnings();
    try {
      // A fails remotely and becomes pending.
      await assert.doesNotReject(config.setSetting(key, pendingA));
      assert.equal(config.hasPendingSettingWrite(key), true);
      assert.equal(await config.getSetting(key), pendingA);

      remoteRules.delete(`PUT:${key}`);
      // Hold the response to flush(A); while it is delayed, setSetting(B) is queued.
      let releaseGatedPut;
      const gatedPutGate = new Promise((resolve) => {
        releaseGatedPut = resolve;
      });
      let markGatedPutStarted;
      const gatedPutStarted = new Promise((resolve) => {
        markGatedPutStarted = resolve;
      });
      let putCalls = 0;
      globalThis.fetch = async (url, init) => {
        if (init && init.method === 'PUT') {
          putCalls += 1;
          if (putCalls === 1) {
            const response = await originalFetch(url, init);
            markGatedPutStarted();
            await gatedPutGate;
            return response;
          }
        }
        return originalFetch(url, init);
      };

      const flushA = config.flushPendingSetting(key);
      await gatedPutStarted;
      const setB = config.setSetting(key, newerB);
      releaseGatedPut();

      // A's flush reports false (superseded) and B runs after it, winning remotely and locally.
      assert.equal(await flushA, false);
      await assert.doesNotReject(setB);
      assert.equal(config.hasPendingSettingWrite(key), false);
      assert.equal(await config.getSetting(key), newerB);
      assert.equal(remoteStore.get(key), newerB);
    } finally {
      capture.restore();
    }

    assert.equal(
      capture.warnings.some(
        (line) => line.includes(pendingA) || line.includes(newerB) || line.includes(REMOTE_TOKEN)
      ),
      false,
      'pending values and the bearer token must never be logged'
    );

    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: null,
      BRIDGE_REMOTE_SETTINGS_TOKEN: null,
      ...paths,
    });
    assert.equal(await loadConfig().getSetting(key), newerB);
  });

  it('fails closed when secondary_bot_enabled cannot be read remotely, while other keys fall back locally', async () => {
    const paths = localEnv('remote-enabled-fail-closed');
    const localConfig = loadConfig();
    await localConfig.setSetting('secondary_bot_enabled', '1');
    await localConfig.setSetting('secondary_bot_token', 'local-fallback-token');

    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: remoteBaseUrl,
      BRIDGE_REMOTE_SETTINGS_TOKEN: REMOTE_TOKEN,
      ...paths,
    });
    remoteRules.set('GET:secondary_bot_enabled', { status: 500 });
    remoteRules.set('GET:secondary_bot_token', { status: 500 });
    const config = loadConfig();

    const capture = captureWarnings();
    try {
      await assert.rejects(config.getSetting('secondary_bot_enabled'), /secondary_bot_enabled/);
      // Other keys keep the local fallback behavior.
      assert.equal(await config.getSetting('secondary_bot_token'), 'local-fallback-token');
    } finally {
      capture.restore();
    }

    assert.ok(
      capture.warnings.some((line) => line.includes('無法確認 secondary_bot_enabled 狀態')),
      'expected a fail-closed warning'
    );
    assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);
  });

  it('fails closed when secondary_bot_qr_restricted_until cannot be read remotely, while other keys fall back locally', async () => {
    const paths = localEnv('remote-qr-restriction-fail-closed');
    const localConfig = loadConfig();
    await localConfig.setSetting('secondary_bot_qr_restricted_until', '1790000000000');
    await localConfig.setSetting('secondary_bot_token', 'local-fallback-token');

    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: remoteBaseUrl,
      BRIDGE_REMOTE_SETTINGS_TOKEN: REMOTE_TOKEN,
      ...paths,
    });
    remoteRules.set('GET:secondary_bot_qr_restricted_until', { status: 500 });
    remoteRules.set('GET:secondary_bot_token', { status: 500 });
    const config = loadConfig();

    const capture = captureWarnings();
    try {
      await assert.rejects(
        config.getSetting('secondary_bot_qr_restricted_until'),
        (err) => {
          assert.match(err.message, /無法從遠端讀取 secondary_bot_qr_restricted_until: HTTP 500/);
          assert.equal(err.message.includes(REMOTE_TOKEN), false);
          return true;
        }
      );
      // Other non-enabled keys keep the local fallback behavior.
      assert.equal(await config.getSetting('secondary_bot_token'), 'local-fallback-token');
    } finally {
      capture.restore();
    }

    assert.ok(
      capture.warnings.some(
        (line) => line.includes('無法確認 QR 限制冷卻狀態') && line.includes('secondary_bot_qr_restricted_until')
      ),
      'expected a fail-closed warning for the QR restriction cooldown'
    );
    assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);
    assert.deepEqual(
      requests.map((request) => request.method),
      ['GET', 'GET']
    );
  });

  it('fails closed when secondary_bot_instance_lease cannot be read remotely, while other keys fall back locally', async () => {
    const paths = localEnv('remote-instance-lease-fail-closed');
    const localConfig = loadConfig();
    await localConfig.setSetting(
      'secondary_bot_instance_lease',
      JSON.stringify({ owner: 'stale-local-owner', expiresAt: Date.now() + 60_000 })
    );
    await localConfig.setSetting('secondary_bot_token', 'local-fallback-token');

    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: remoteBaseUrl,
      BRIDGE_REMOTE_SETTINGS_TOKEN: REMOTE_TOKEN,
      ...paths,
    });
    remoteRules.set('GET:secondary_bot_instance_lease', { status: 500 });
    remoteRules.set('GET:secondary_bot_token', { status: 500 });
    const config = loadConfig();

    const capture = captureWarnings();
    try {
      await assert.rejects(
        config.getSetting('secondary_bot_instance_lease'),
        (err) => {
          assert.match(
            err.message,
            /無法從遠端讀取 secondary_bot_instance_lease: HTTP 500/
          );
          assert.equal(err.message.includes(REMOTE_TOKEN), false);
          return true;
        }
      );
      // Other non-enabled keys keep the local fallback behavior.
      assert.equal(await config.getSetting('secondary_bot_token'), 'local-fallback-token');
    } finally {
      capture.restore();
    }

    assert.ok(
      capture.warnings.some(
        (line) =>
          line.includes('無法確認跨實例租約') &&
          line.includes('secondary_bot_instance_lease')
      ),
      'expected a fail-closed warning for the instance lease'
    );
    assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);
    assert.deepEqual(
      requests.map((request) => request.method),
      ['GET', 'GET']
    );
  });

  it('strictly rejects a failed instance-lease write without leaving a pending local value', async () => {
    const paths = remoteEnv('remote-lease-strict-write');
    const remoteLease = JSON.stringify({
      owner: 'remote-owner',
      expiresAt: Date.now() + 60_000,
    });
    remoteStore.set('secondary_bot_instance_lease', remoteLease);
    const config = loadConfig();

    remoteRules.set('PUT:secondary_bot_instance_lease', { status: 500 });
    const capture = captureWarnings();
    try {
      await assert.rejects(
        config.setSetting(
          'secondary_bot_instance_lease',
          JSON.stringify({ owner: 'local-owner', expiresAt: Date.now() + 60_000 })
        ),
        /HTTP 500/
      );
      assert.equal(
        config.hasPendingSettingWrite('secondary_bot_instance_lease'),
        false,
        'a strict lease write must not leave a pending local value'
      );
      remoteRules.delete('PUT:secondary_bot_instance_lease');
      assert.equal(
        await config.getSetting('secondary_bot_instance_lease'),
        remoteLease,
        'a later read must return the authoritative remote lease, not a local fallback'
      );
    } finally {
      capture.restore();
    }
    assert.ok(
      capture.warnings.some((line) => line.includes('嚴格模式')),
      'expected a strict-write warning'
    );
    assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);
  });

  it('forwards the lease release owner hint and surfaces lease conflicts', async () => {
    remoteEnv('remote-lease-owner');
    const config = loadConfig();
    const leaseValue = JSON.stringify({ owner: 'owner-alpha', expiresAt: Date.now() + 60_000 });

    remoteRules.set('PUT:secondary_bot_instance_lease', {
      status: 200,
      body: { success: true, data: { key: 'secondary_bot_instance_lease' } },
    });
    await config.setSetting('secondary_bot_instance_lease', leaseValue, { owner: 'owner-alpha' });
    const leasePut = requests.find((request) => request.method === 'PUT');
    assert.deepEqual(leasePut.body, { value: leaseValue, owner: 'owner-alpha' });

    remoteRules.set('PUT:secondary_bot_instance_lease', {
      status: 409,
      body: { success: false, code: 'LEASE_CONFLICT', error: '租約目前由其他橋接實例持有' },
    });
    const capture = captureWarnings();
    try {
      await assert.rejects(
        config.setSetting('secondary_bot_instance_lease', '', { owner: 'owner-alpha' }),
        (err) => {
          assert.equal(err.status, 409);
          assert.equal(err.code, 'LEASE_CONFLICT');
          return true;
        }
      );
    } finally {
      capture.restore();
    }
  });

  it('aborts a stalled error body within the remote timeout', async () => {
    remoteEnv('stalled-body');
    const config = loadConfig();
    remoteRules.set('PUT:secondary_bot_instance_lease', { status: 500, stallBody: true });
    const started = Date.now();
    await assert.rejects(
      config.setSetting('secondary_bot_instance_lease', '', { owner: 'owner-stall' })
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 6000, `stalled body should abort near the 4s timeout, took ${elapsed}ms`);
  });

  it('warns and stays local-only when only one remote env variable is set', async () => {
    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: remoteBaseUrl,
      BRIDGE_REMOTE_SETTINGS_TOKEN: null,
      ...tempPaths('remote-incomplete'),
    });

    const capture = captureWarnings();
    let config;
    try {
      config = loadConfig();
      await assert.doesNotReject(config.setSetting('secondary_bot_token', 'local-only-token'));
      assert.equal(await config.getSetting('secondary_bot_token'), 'local-only-token');
    } finally {
      capture.restore();
    }

    assert.equal(requests.length, 0);
    assert.ok(
      capture.warnings.some((line) => line.includes('遠端設定不完整')),
      'expected a one-time incomplete-config warning'
    );
    assert.equal(capture.warnings.some((line) => line.includes(REMOTE_TOKEN)), false);
  });

  it('logs remote mode activation without leaking the token', async () => {
    remoteEnv('remote-enabled-log');

    const warningCapture = captureWarnings();
    const logCapture = captureLogs();
    try {
      loadConfig();
    } finally {
      warningCapture.restore();
      logCapture.restore();
    }

    assert.ok(
      logCapture.logs.some(
        (line) => line.includes('已啟用遠端設定模式') && line.includes(remoteBaseUrl)
      ),
      'expected a remote-mode activation log'
    );
    assert.equal(logCapture.logs.some((line) => line.includes(REMOTE_TOKEN)), false);
    assert.equal(
      warningCapture.warnings.some((line) => line.includes('遠端設定不完整')),
      false
    );
  });

  it('does not enable remote mode for non-loopback http URLs (no token is sent)', async () => {
    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: 'http://example.com',
      BRIDGE_REMOTE_SETTINGS_TOKEN: REMOTE_TOKEN,
      ...tempPaths('non-loopback-http'),
    });

    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('remote fetch must not be used for non-loopback http URLs');
    };

    const capture = captureWarnings();
    let config;
    try {
      config = loadConfig();
      await config.setSetting('secondary_bot_token', 'local-only-value');
      assert.equal(await config.getSetting('secondary_bot_token'), 'local-only-value');
    } finally {
      capture.restore();
    }

    assert.equal(fetchCalls, 0);
    assert.equal(requests.length, 0);
    assert.ok(
      capture.warnings.some((line) => line.includes('BRIDGE_REMOTE_SETTINGS_URL')),
      'expected a one-time invalid URL warning'
    );
    assert.equal(
      capture.warnings.some((line) => line.includes(REMOTE_TOKEN)),
      false,
      'the invalid URL warning must not include the token'
    );
  });

  it('rejects remote URLs with embedded credentials without logging them', async () => {
    setEnv({
      BRIDGE_REMOTE_SETTINGS_URL: 'https://user:supersecret@example.invalid/api',
      BRIDGE_REMOTE_SETTINGS_TOKEN: REMOTE_TOKEN,
      ...tempPaths('embedded-credentials'),
    });

    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('remote fetch must not be used for URLs with credentials');
    };

    const capture = captureWarnings();
    const logCapture = captureLogs();
    let config;
    try {
      config = loadConfig();
      await config.setSetting('secondary_bot_token', 'local-only-value');
      assert.equal(await config.getSetting('secondary_bot_token'), 'local-only-value');
    } finally {
      capture.restore();
      logCapture.restore();
    }

    assert.equal(fetchCalls, 0);
    assert.equal(requests.length, 0);
    const allOutput = [...capture.warnings, ...logCapture.logs].join('\n');
    assert.ok(allOutput.includes('BRIDGE_REMOTE_SETTINGS_URL'), 'expected a one-time invalid URL warning');
    assert.equal(allOutput.includes('supersecret'), false, 'credentials must never reach logs');
    assert.equal(allOutput.includes('user:'), false, 'credentials must never reach logs');
    assert.equal(allOutput.includes(REMOTE_TOKEN), false, 'the token must never reach logs');
    assert.equal(allOutput.includes('已啟用遠端設定模式'), false, 'remote mode must stay disabled');
  });

  it('enables remote mode for loopback http URLs', async () => {
    remoteEnv('loopback-http');
    const config = loadConfig();

    await config.setSetting('secondary_bot_token', 'loopback-value');

    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].url,
      `/api/internal/bridge-settings/${encodeURIComponent('secondary_bot_token')}`
    );
    assert.equal(requests[0].authorization, `Bearer ${REMOTE_TOKEN}`);
  });

  it('keeps getSqliteDb available (local and remote modes)', async () => {
    let sqliteSupported = true;
    try {
      await import('node:sqlite');
    } catch {
      sqliteSupported = false;
    }

    localEnv('sqlite-local');
    const localConfig = loadConfig();
    const localDb = localConfig.getSqliteDb();
    if (!sqliteSupported) {
      assert.equal(localDb, null);
      return;
    }
    assert.ok(localDb);
    assert.equal(localDb.prepare('SELECT 1 AS ok').get().ok, 1);

    remoteEnv('sqlite-remote');
    const remoteConfig = loadConfig();
    const remoteDb = remoteConfig.getSqliteDb();
    assert.ok(remoteDb);
    assert.equal(remoteDb.prepare('SELECT 1 AS ok').get().ok, 1);
  });
});
