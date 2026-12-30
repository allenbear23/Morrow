import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const BOT_PATH = path.join(testDir, '..', 'secondaryBot.js');
const CONFIG_PATH = path.join(testDir, '..', 'config.js');
const BRIDGE_PATH = path.join(testDir, '..', 'bridge-server.js');

function loadIsolatedBot(tmpDir, envOverrides = {}) {
  const prevEnv = {
    SECONDARY_BOT_DB_PATH: process.env.SECONDARY_BOT_DB_PATH,
    SECONDARY_BOT_SETTINGS_PATH: process.env.SECONDARY_BOT_SETTINGS_PATH,
    BRIDGE_REMOTE_SETTINGS_URL: process.env.BRIDGE_REMOTE_SETTINGS_URL,
    BRIDGE_REMOTE_SETTINGS_TOKEN: process.env.BRIDGE_REMOTE_SETTINGS_TOKEN,
    SECONDARY_BOT_TOKEN: process.env.SECONDARY_BOT_TOKEN,
  };
  process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'audit.sqlite');
  process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'audit.json');
  delete process.env.BRIDGE_REMOTE_SETTINGS_URL;
  delete process.env.BRIDGE_REMOTE_SETTINGS_TOKEN;
  delete process.env.SECONDARY_BOT_TOKEN;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  for (const modPath of [BOT_PATH, CONFIG_PATH, path.join(testDir, '..', 'db.js')]) {
    delete require.cache[require.resolve(modPath)];
  }
  const config = require(CONFIG_PATH);
  const bot = require(BOT_PATH);

  const cleanup = () => {
    bot.stopKeepAliveTimer();
    bot.clearPendingUnsendTimers();
    config.closeSqliteDb();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  return { bot, config, cleanup };
}

describe('secondary bot & bridge audit regression tests (BOT-01..BOT-10, PERF-11)', () => {
  const tmpDirs = [];
  const makeTmpDir = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-audit-'));
    tmpDirs.push(dir);
    return dir;
  };

  after(() => {
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('BOT-01: withSecondaryBotAuthRetry handles restriction/revoked errors on refresh and post-retry', () => {
    const source = fs.readFileSync(BOT_PATH, 'utf8');
    const start = source.indexOf('async function withSecondaryBotAuthRetry');
    const end = source.indexOf('async function sendViaSecondaryBot', start);
    assert.ok(start !== -1 && end !== -1);
    const body = source.slice(start, end);

    // Captures refreshErr in both revoked and non-revoked branches.
    assert.equal((body.match(/let refreshErr = null;/g) || []).length, 2);
    assert.equal((body.match(/if \(refreshErr && isLineRestrictionError\(refreshErr\)\)/g) || []).length, 2);
    assert.match(body, /if \(refreshErr && isCredentialRevokedError\(refreshErr\)\)/);
    // Retried operations go through runRetryOperation which catches restriction/revoked.
    assert.match(body, /return await runRetryOperation\(activeClient\);/);
    assert.match(body, /return await runRetryOperation\(retryClient\);/);
  });

  it('BOT-02: sendViaSecondaryBot re-binds opClient after fetchJoinedChats and guards every RPC', () => {
    const source = fs.readFileSync(BOT_PATH, 'utf8');
    const start = source.indexOf('async function sendViaSecondaryBot');
    const end = source.indexOf('async function resolveSecondaryBotTarget', start);
    assert.ok(start !== -1 && end !== -1);
    const body = source.slice(start, end);

    assert.match(body, /chats = await withSecondaryBotAuthRetry\(c => c\.fetchJoinedChats\(\)\);\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*opEpoch = sessionEpoch;\s*opClient = client;\s*assertOpSessionCurrent\(\);/);
    assert.match(body, /await behaviorSim\.beforeSend\(cleanMsg\);\s*assertOpSessionCurrent\(\);/);
    assert.match(body, /await rateLimiter\.waitForSlot\(3000\);\s*assertOpSessionCurrent\(\);/);
    assert.doesNotMatch(body, /\bclient\.base\.talk\./);
    assert.doesNotMatch(body, /\bclient\.getChat\(/);
    assert.match(body, /pendingUnsendTimers\.add\(timer\);/);
  });

  it('BOT-03: initSecondaryBot skips Attempt 2 on V3_TOKEN_CLIENT_LOGGED_OUT and ignores env SECONDARY_BOT_TOKEN', async () => {
    const tmpDir = makeTmpDir();
    const { bot, config, cleanup } = loadIsolatedBot(tmpDir, {
      SECONDARY_BOT_TOKEN: JSON.stringify({ accessToken: 'bridge-secret-must-never-leak' }),
    });
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('fetch should not be called');
    };
    try {
      await config.setSetting('secondary_bot_token', '');
      await bot.initSecondaryBot();
      assert.equal(fetchCalls, 0);
      await assert.rejects(() => bot.ensureSecondaryBotClient(), /尚未登入/);
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = origFetch;
      cleanup();
    }
  });

  it('BOT-04: AdaptiveRateLimiter.waitForSlot atomically spaces concurrent callers', async () => {
    const tmpDir = makeTmpDir();
    const { bot, cleanup } = loadIsolatedBot(tmpDir);
    try {
      const limiter = new bot.AdaptiveRateLimiter();
      limiter.currentIntervalMs = 80;
      const resolvedAt = [];
      await Promise.all([
        limiter.waitForSlot(500).then(() => resolvedAt.push(Date.now())),
        limiter.waitForSlot(500).then(() => resolvedAt.push(Date.now())),
        limiter.waitForSlot(500).then(() => resolvedAt.push(Date.now())),
      ]);
      resolvedAt.sort((a, b) => a - b);
      // First resolves immediately, second after ~80ms, third after ~160ms (with +-15% jitter).
      assert.ok(
        resolvedAt[2] - resolvedAt[0] >= 100,
        `concurrent callers should be spaced, got spread ${resolvedAt[2] - resolvedAt[0]}ms`
      );
    } finally {
      cleanup();
    }
  });

  it('BOT-05: bridge-server blocks GET /groups with 403 and skips lazy login on GET /status when disabled', async () => {
    const { createBridgeServer } = require(BRIDGE_PATH);
    let statusCalled = 0;
    let groupsCalled = 0;
    const botStub = {
      async checkSecondaryBotStatus() {
        statusCalled += 1;
        return { online: true };
      },
      async getSecondaryBotJoinedGroups() {
        groupsCalled += 1;
        return [];
      },
    };
    const token = 'test-bridge-token-disabled-check';
    const server = createBridgeServer({
      token,
      bot: botStub,
      logger: { log() {}, error() {} },
      getSetting: async (key) => (key === 'secondary_bot_enabled' ? '0' : null),
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const groupsRes = await fetch(`${base}/groups`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(groupsRes.status, 403);
      const groupsBody = await groupsRes.json();
      assert.equal(groupsBody.code, 'SECONDARY_BOT_DISABLED');
      assert.equal(groupsCalled, 0);

      const statusRes = await fetch(`${base}/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(statusRes.status, 200);
      const statusBody = await statusRes.json();
      assert.equal(statusBody.success, true);
      assert.equal(statusBody.data.online, false);
      assert.equal(statusBody.data.status, 'offline');
      assert.equal(statusCalled, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('BOT-06: simulateNetworkLatency does not mutate latencySamples.success, handles u=0, and caps <= 500ms', () => {
    const tmpDir = makeTmpDir();
    const { bot, cleanup } = loadIsolatedBot(tmpDir);
    const origRandom = Math.random;
    try {
      bot.latencySamples.success.length = 0;
      const input = [90, 20, 50, 10, 40, 80, 30, 70, 60, 15, 25, 100000];
      for (const s of input) bot.recordLatencySample(s, true);
      const snapshotBefore = [...bot.latencySamples.success];

      // Force u = 0 (edge case for erfinv) and u = 0.999999 (extreme tail).
      Math.random = () => 0;
      const low = bot.simulateNetworkLatency();
      assert.ok(Number.isFinite(low) && low >= 1 && low <= 500, `expected finite [1..500], got ${low}`);

      Math.random = () => 0.999999;
      const high = bot.simulateNetworkLatency();
      assert.ok(Number.isFinite(high) && high >= 1 && high <= 500, `expected finite [1..500], got ${high}`);

      // Original FIFO order must not be mutated by sort().
      assert.deepEqual(bot.latencySamples.success, snapshotBefore);
    } finally {
      Math.random = origRandom;
      cleanup();
    }
  });

  it('BOT-07: device is pinned to ANDROIDSECONDARY and never rotates after repeated failures', () => {
    const tmpDir = makeTmpDir();
    const { bot, cleanup } = loadIsolatedBot(tmpDir);
    const originalWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args);
    try {
      const profile = bot.getCurrentDeviceProfile();
      assert.equal(profile.id, 'android_secondary');
      assert.equal(profile.device, 'ANDROIDSECONDARY');
      assert.equal(profile.modelName, 'SM-X906B');
      assert.equal(profile.lineApplication, 'ANDROIDSECONDARY\t26.6.2\tAndroid OS\t16');
      assert.equal(bot.selectNextDeviceProfile, undefined, 'selectNextDeviceProfile must no longer be exported');
      assert.equal(bot.DEVICE_POOL, undefined, 'DEVICE_POOL must no longer be exported');

      // Repeated failures (revoked / restriction / 403 / 429 / QR-style) must only update diagnostics.
      const failures = [
        new Error('NOT_AUTHORIZED_DEVICE'),
        new Error('Request internal failed: {"code":"ABUSE_BLOCK"}'),
        new Error('Request failed: {"code":"V3_TOKEN_CLIENT_LOGGED_OUT"}'),
        new Error('Request internal failed: {"code":"EXCESSIVE_ACCESS"}'),
        new Error('E2EE_GROUP_TOO_MANY_MEMBERS'),
        new Error('HTTP 403 Forbidden'),
        new Error('HTTP 429 Too Many Requests'),
        new Error('network timeout ECONNRESET'),
      ];
      for (let round = 0; round < 3; round += 1) {
        for (const err of failures) bot.rateLimiter.onFailure(err);
      }

      assert.equal(bot.getCurrentDeviceProfile(), profile, 'profile object must stay the single fixed profile');
      assert.equal(bot.getCurrentDeviceProfile().id, 'android_secondary');
      assert.equal(bot.getCurrentDeviceProfile().device, 'ANDROIDSECONDARY');
      assert.ok(profile.consecutiveFails > 0, 'failures should still be counted for diagnostics');
      assert.ok(profile.banScore > 0, 'failures should still update banScore for diagnostics');
      assert.ok(warnings.length > 0, 'high failure/banScore should log diagnostics');

      const source = fs.readFileSync(BOT_PATH, 'utf8');
      assert.doesNotMatch(source, /selectNextDeviceProfile|DEVICE_POOL/);
    } finally {
      console.warn = originalWarn;
      cleanup();
    }
  });

  it('BOT-08 & PERF-11: shutdownBridgeServer drains in-flight requests, flushes settings, and closes SQLite', async () => {
    const { createBridgeServer, shutdownBridgeServer } = require(BRIDGE_PATH);
    let releaseHandler;
    let botShutdownCalled = false;
    let flushAllCalled = false;
    let closeDbCalled = false;

    const botStub = {
      stopKeepAliveTimer() {},
      async shutdownSecondaryBot() {
        botShutdownCalled = true;
      },
      async checkSecondaryBotStatus() {
        await new Promise((r) => { releaseHandler = r; });
        return { online: false, status: 'offline', login_status: 'idle' };
      },
    };
    const token = 'test-shutdown-token';
    const server = createBridgeServer({
      token,
      bot: botStub,
      logger: { log() {}, error() {} },
      getSetting: async () => '1',
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;

    const inflightReq = fetch(`${base}/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    // Wait until handler is in-flight.
    while (!releaseHandler) {
      await new Promise((r) => setTimeout(r, 10));
    }

    const shutdownPromise = shutdownBridgeServer(server, botStub, {
      graceMs: 2000,
      configMod: {
        async flushAllPendingSettings() {
          flushAllCalled = true;
        },
        closeSqliteDb() {
          closeDbCalled = true;
        },
      },
    });
    releaseHandler();
    const resp = await inflightReq;
    assert.equal(resp.status, 200);
    await shutdownPromise;

    assert.equal(botShutdownCalled, true);
    assert.equal(flushAllCalled, true);
    assert.equal(closeDbCalled, true);
  });

  it('PERF-11: SQLite enables WAL + idx_line_groups_updated_at, and remote getSetting caches non-security keys', async () => {
    const tmpDir = makeTmpDir();
    const { config, cleanup } = loadIsolatedBot(tmpDir);
    try {
      const db = config.getSqliteDb();
      assert.ok(db);
      const journalMode = db.prepare('PRAGMA journal_mode').get();
      assert.equal(String(journalMode.journal_mode).toLowerCase(), 'wal');
      const idx = db
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_line_groups_updated_at'")
        .get();
      assert.ok(idx, 'idx_line_groups_updated_at index must exist');
    } finally {
      cleanup();
    }

    // Remote cache test: line_group_id is cached for 5s, secondary_bot_enabled is never cached.
    let groupGets = 0;
    let enabledGets = 0;
    const remoteServer = http.createServer((req, res) => {
      if (req.url === '/api/internal/bridge-settings/line_group_id') {
        groupGets += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, data: { key: 'line_group_id', value: 'C123' } }));
        return;
      }
      if (req.url === '/api/internal/bridge-settings/secondary_bot_enabled') {
        enabledGets += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, data: { key: 'secondary_bot_enabled', value: '1' } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => remoteServer.listen(0, '127.0.0.1', resolve));
    const remoteUrl = `http://127.0.0.1:${remoteServer.address().port}`;
    const tmpDir2 = makeTmpDir();
    const loaded = loadIsolatedBot(tmpDir2, {
      BRIDGE_REMOTE_SETTINGS_URL: remoteUrl,
      BRIDGE_REMOTE_SETTINGS_TOKEN: 'remote-test-token',
    });
    try {
      assert.equal(await loaded.config.getSetting('line_group_id'), 'C123');
      assert.equal(await loaded.config.getSetting('line_group_id'), 'C123');
      assert.equal(groupGets, 1, 'non-security remote key should be served from 5s TTL cache');

      assert.equal(await loaded.config.getSetting('secondary_bot_enabled'), '1');
      assert.equal(await loaded.config.getSetting('secondary_bot_enabled'), '1');
      assert.equal(enabledGets, 2, 'security-critical secondary_bot_enabled must never be cached');
    } finally {
      loaded.cleanup();
      await new Promise((resolve) => remoteServer.close(resolve));
    }
  });

  it('BOT-09 & BOT-10: createRealisticFetch omits invalid dispatcher, and isAuthRetryableError avoids bare substring false positives', () => {
    const source = fs.readFileSync(BOT_PATH, 'utf8');
    const fetchStart = source.indexOf('function createRealisticFetch');
    const fetchEnd = source.indexOf('const MAX_SIMULATED_NETWORK_LATENCY_MS', fetchStart);
    assert.ok(fetchStart !== -1 && fetchEnd !== -1);
    const fetchBody = source.slice(fetchStart, fetchEnd);
    assert.doesNotMatch(fetchBody, /new http\.Agent|new https\.Agent|\bdispatcher\s*:/);

    const tmpDir = makeTmpDir();
    const { bot, cleanup } = loadIsolatedBot(tmpDir);
    try {
      assert.equal(bot.isAuthRetryableError(new Error('request failed id=req-119401-abc')), false);
      assert.equal(bot.isAuthRetryableError(new Error('tokenizer parse failed')), false);
      assert.equal(bot.isAuthRetryableError(new Error('MUST_REFRESH_V3_TOKEN')), true);
      assert.equal(bot.isAuthRetryableError(new Error('HTTP 401 Unauthorized')), true);
      assert.equal(bot.isAuthRetryableError({ status: 401 }), true);
      assert.equal(bot.isAuthRetryableError(new Error('invalid access token')), true);
    } finally {
      cleanup();
    }
  });

  it('P12: bridge-server GET /status reports clear sanitized error on fail-closed settings read', async () => {
    const { createBridgeServer } = require(BRIDGE_PATH);
    const token = 'secret-bridge-token-p12-must-redact';
    const server = createBridgeServer({
      token,
      bot: {
        async checkSecondaryBotStatus() {
          throw new Error('must not be called when fail-closed');
        },
      },
      logger: { log() {}, error() {} },
      getSetting: async () => {
        throw new Error(`HTTP 401 unauthorized with ${token}`);
      },
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const res = await fetch(`${base}/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.equal(body.data.online, false);
      assert.equal(body.data.status, 'offline');
      assert.equal(typeof body.data.error, 'string');
      assert.match(body.data.error, /無法讀取副帳號設定/);
      assert.equal(body.data.error.includes(token), false, 'token must be redacted from error');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
