import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { invalidateSettingsCache, upsertLineGroupMember } from '../worker/src/db/repositories.ts';
import { sendDailyReminder } from '../worker/src/services/reminder.ts';
import {
  BRIDGE_TIMEOUTS,
  bridgeGetStatus,
} from '../worker/src/services/secondaryBotBridge.ts';
import {
  SecondaryBotGroupsResponseSchema,
  SecondaryBotLogoutResponseSchema,
  SecondaryBotQrResponseSchema,
  SecondaryBotSendResponseSchema,
  SecondaryBotSettingsPatchResponseSchema,
  SecondaryBotStatusResponseSchema,
  SecondaryBotTriggerResponseSchema,
  SecondaryBotUnsendResponseSchema,
} from '../shared/contracts.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';
import bridgeServerModule from '../server/bridge-server.js';

const { createBridgeServer } = bridgeServerModule;
const BRIDGE_TOKEN = 'unit-test-bridge-token-fixture-0123456789';
const BRIDGE_URL = 'https://bridge.example.test';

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

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function authHeaders(token, extra = {}) {
  return { Authorization: `Bearer ${token}`, ...extra };
}

function addDbAdmin(db, userId) {
  db.tables.admin_users.set(userId, {
    user_id: userId,
    user_name: '',
    created_at: new Date().toISOString(),
  });
}

function bridgeConfig(overrides = {}) {
  return {
    enabled: true,
    targetGroupId: 'C_SEC_GROUP',
    configuredTargetGroupId: 'C_SEC_GROUP',
    bridgeUrl: BRIDGE_URL,
    bridgeUrlRaw: BRIDGE_URL,
    bridgeUrlInvalid: false,
    bridgeUrlEnvLocked: false,
    token: BRIDGE_TOKEN,
    tokenConfigured: true,
    ready: true,
    ...overrides,
  };
}

async function setupBridgeConfigured(db, env, app) {
  db.tables.settings.set('secondary_bot_enabled', '1');
  db.tables.settings.set('secondary_bot_target', 'C_SEC_GROUP');
  db.tables.settings.set('secondary_bot_url', BRIDGE_URL);
  db.tables.settings.set('line_group_id', 'C_MAIN_GROUP');
  addDbAdmin(db, 'U_ADMIN_SEC_1');
  const admin = await createSession(env, {
    userId: 'U_ADMIN_SEC_1',
    displayName: 'Admin',
    isAdmin: true,
  });
  return { admin };
}

describe('secondary bot Worker routes (mocked bridge)', () => {
  let db;
  let env;
  let app;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    invalidateSettingsCache();
    db = new InMemoryD1Database();
    env = makeEnv(db, { SECONDARY_BOT_TOKEN: BRIDGE_TOKEN });
    app = createApp();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('reports disabled / not_configured status without calling the bridge', async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('should not be called');
    };
    db.tables.settings.set('line_group_id', 'C_MAIN_GROUP');
    invalidateSettingsCache();
    addDbAdmin(db, 'U_ADMIN_STATUS');
    const admin = await createSession(env, {
      userId: 'U_ADMIN_STATUS',
      displayName: 'Admin',
      isAdmin: true,
    });

    const disabledRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(disabledRes.status, 200);
    assert.match(disabledRes.headers.get('cache-control') ?? '', /no-store/);
    const disabled = SecondaryBotStatusResponseSchema.parse(await disabledRes.json());
    assert.equal(disabled.data.status, 'disabled');
    assert.equal(disabled.data.enabled, false);
    assert.equal(disabled.data.targetGroupId, 'C_MAIN_GROUP');

    db.tables.settings.set('secondary_bot_enabled', '1');
    invalidateSettingsCache();
    const missingRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(missingRes.status, 200);
    const missing = SecondaryBotStatusResponseSchema.parse(await missingRes.json());
    assert.equal(missing.data.status, 'not_configured');
    assert.equal(missing.data.bridgeUrlConfigured, false);
    assert.equal(missing.data.tokenConfigured, true);
    assert.equal(fetchCalls, 0);
  });

  it('proxies bridge status with bearer auth and normalizes connected payload', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);
    const seen = [];
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), init });
      return jsonResponse({
        success: true,
        data: {
          online: true,
          status: 'online',
          login_status: 'logged_in',
          user: { displayName: '副帳號', mid: 'U_bot_1' },
          error: null,
          deviceProfile: 'chrome-desktop',
        },
      });
    };

    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.equal(bodyText.includes(BRIDGE_TOKEN), false);
    const json = SecondaryBotStatusResponseSchema.parse(JSON.parse(bodyText));
    assert.equal(json.data.status, 'connected');
    assert.equal(json.data.connected, true);
    assert.equal(json.data.user?.displayName, '副帳號');
    assert.equal(json.data.deviceProfile, 'chrome-desktop');
    assert.equal(json.data.targetGroupId, 'C_SEC_GROUP');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, `${BRIDGE_URL}/status`);
    assert.equal(seen[0].init.headers.Authorization, `Bearer ${BRIDGE_TOKEN}`);
    assert.equal(seen[0].init.redirect, 'manual');
    assert.equal(seen[0].init.credentials, 'omit');
  });

  it('rejects oversized bridge responses without leaking the token', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            online: true,
            status: 'online',
            login_status: 'logged_in',
            user: null,
            error: 'x'.repeat(300 * 1024),
            deviceProfile: 'chrome',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(text.includes(BRIDGE_TOKEN), false);
    const json = SecondaryBotStatusResponseSchema.parse(JSON.parse(text));
    assert.equal(json.data.status, 'disconnected');
    assert.match(json.data.lastError ?? '', /過大/);
  });

  it('returns 200 waking when bridge is unreachable and disconnected when it rejects the token, without leaking the token', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);

    globalThis.fetch = async () => {
      throw new TypeError('network down (leak token ' + BRIDGE_TOKEN + ')');
    };
    const unreachableRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(unreachableRes.status, 200);
    const unreachableText = await unreachableRes.text();
    assert.equal(unreachableText.includes(BRIDGE_TOKEN), false);
    const unreachable = SecondaryBotStatusResponseSchema.parse(JSON.parse(unreachableText));
    assert.equal(unreachable.data.status, 'waking');
    assert.equal(unreachable.data.connected, false);
    assert.ok(unreachable.data.lastError);
    assert.match(unreachable.data.message, /正在喚醒或連線中/);

    globalThis.fetch = async () => jsonResponse({ success: false, error: 'unauthorized' }, 401);
    const authRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(authRes.status, 200);
    const authText = await authRes.text();
    assert.equal(authText.includes(BRIDGE_TOKEN), false);
    const authJson = SecondaryBotStatusResponseSchema.parse(JSON.parse(authText));
    assert.equal(authJson.data.status, 'disconnected');
    assert.match(authJson.data.lastError ?? '', /驗證失敗/);
  });

  it('reports waking status for a 429 hibernating bridge and a non-JSON 503 gateway page', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);

    globalThis.fetch = async () =>
      new Response('Too Many Requests', {
        status: 429,
        headers: { 'x-render-routing': 'hibernate-rate-limited' },
      });
    const wakingRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(wakingRes.status, 200);
    const wakingText = await wakingRes.text();
    assert.equal(wakingText.includes(BRIDGE_TOKEN), false);
    const waking = SecondaryBotStatusResponseSchema.parse(JSON.parse(wakingText));
    assert.equal(waking.data.status, 'waking');
    assert.equal(waking.data.connected, false);
    assert.match(waking.data.lastError ?? '', /休眠中喚醒/);
    assert.match(waking.data.message, /正在喚醒或連線中/);

    // Our bridge's own rate limiter 429 is an application error, not hibernation.
    globalThis.fetch = async () =>
      jsonResponse(
        { success: false, error: '請求過於頻繁，請稍後再試', code: 'RATE_LIMITED' },
        429
      );
    const limitedRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(limitedRes.status, 200);
    const limited = SecondaryBotStatusResponseSchema.parse(await limitedRes.json());
    assert.equal(limited.data.status, 'disconnected');
    assert.equal(limited.data.connected, false);
    assert.match(limited.data.lastError ?? '', /請求過於頻繁/);
    assert.equal(/喚醒/.test(limited.data.message), false);

    globalThis.fetch = async () =>
      new Response('Service Unavailable', {
        status: 503,
        headers: { 'Content-Type': 'text/plain' },
      });
    const gatewayRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(gatewayRes.status, 200);
    const gatewayText = await gatewayRes.text();
    assert.equal(gatewayText.includes(BRIDGE_TOKEN), false);
    const gateway = SecondaryBotStatusResponseSchema.parse(JSON.parse(gatewayText));
    assert.equal(gateway.data.status, 'waking');
    assert.equal(gateway.data.connected, false);
    assert.match(gateway.data.lastError ?? '', /HTTP 503/);
  });

  it('reports waking status when the bridge status call times out', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);
    globalThis.fetch = async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = SecondaryBotStatusResponseSchema.parse(await res.json());
    assert.equal(json.data.status, 'waking');
    assert.equal(json.data.connected, false);
    assert.equal(json.data.lastError, '副帳號橋接服務回應逾時，請稍後再試');
    assert.match(json.data.message, /正在喚醒或連線中/);
  });

  it('keeps 3xx bridge redirects out of the success path at the route level', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response(null, {
        status: 302,
        headers: { location: `https://evil.example/steal?token=${BRIDGE_TOKEN}` },
      });
    };
    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(text.includes('evil.example'), false);
    assert.equal(text.includes(BRIDGE_TOKEN), false);
    const json = SecondaryBotStatusResponseSchema.parse(JSON.parse(text));
    assert.equal(json.data.status, 'disconnected');
    assert.equal(json.data.connected, false);
    assert.match(json.data.lastError ?? '', /重新導向/);
    assert.equal(fetchCalls, 1);
  });

  it('maps SECONDARY_BOT_WAKING bridge failures to HTTP 503', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);
    globalThis.fetch = async () => new Response('Too Many Requests', { status: 429 });
    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/groups', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.equal(text.includes(BRIDGE_TOKEN), false);
    const json = JSON.parse(text);
    assert.equal(json.success, false);
    assert.equal(json.code, 'SECONDARY_BOT_WAKING');
    assert.match(json.error, /休眠中喚醒/);
  });

  it('maps a bridge 403 SECONDARY_BOT_DISABLED envelope to a clear disabled failure, not an auth error', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);
    globalThis.fetch = async () =>
      jsonResponse({ success: false, error: '副帳號功能已停用', code: 'SECONDARY_BOT_DISABLED' }, 403);

    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/logout', {
        method: 'POST',
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(res.status, 400);
    const text = await res.text();
    assert.equal(text.includes(BRIDGE_TOKEN), false);
    const json = JSON.parse(text);
    assert.equal(json.success, false);
    assert.equal(json.code, 'SECONDARY_BOT_DISABLED');
    assert.equal(json.error, '副帳號功能已停用');
    assert.equal(/驗證失敗|SECONDARY_BOT_BRIDGE_TOKEN/.test(text), false);
    assert.equal(
      db.tables.audit_logs.filter((row) => row.action === 'secondary_bot_logout').length,
      0
    );

    // The status endpoint reports the disabled state as disconnected, not waking.
    const statusRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(statusRes.status, 200);
    const statusText = await statusRes.text();
    assert.equal(statusText.includes(BRIDGE_TOKEN), false);
    const statusJson = SecondaryBotStatusResponseSchema.parse(JSON.parse(statusText));
    assert.equal(statusJson.data.status, 'disconnected');
    assert.equal(statusJson.data.connected, false);
    assert.equal(statusJson.data.lastError, '副帳號功能已停用');
    assert.equal(/驗證失敗|喚醒/.test(statusJson.data.message), false);

    // A real 401 (wrong bridge token) still maps to the auth-failure message.
    globalThis.fetch = async () =>
      jsonResponse(
        { success: false, error: '未授權：缺少或錯誤的橋接權杖', code: 'UNAUTHORIZED' },
        401
      );
    const authRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/logout', {
        method: 'POST',
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(authRes.status, 502);
    const authText = await authRes.text();
    assert.equal(authText.includes(BRIDGE_TOKEN), false);
    const authJson = JSON.parse(authText);
    assert.equal(authJson.success, false);
    assert.equal(authJson.code, 'SECONDARY_BOT_BRIDGE_ERROR');
    assert.match(authJson.error, /驗證失敗/);
    assert.match(authJson.error, /SECONDARY_BOT_TOKEN/);
  });

  it('PATCH settings validates bridge URL and persists values; settings exposes env token flag', async () => {
    addDbAdmin(db, 'U_ADMIN_PATCH');
    const admin = await createSession(env, {
      userId: 'U_ADMIN_PATCH',
      displayName: 'Admin',
      isAdmin: true,
    });

    const badRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/settings', {
        method: 'PATCH',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ bridgeUrl: 'ftp://bridge.example.test' }),
      }),
      env
    );
    assert.equal(badRes.status, 400);
    const badJson = await badRes.json();
    assert.equal(badJson.success, false);
    assert.equal(badJson.code, 'VALIDATION_ERROR');

    const secretRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/settings', {
        method: 'PATCH',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ token: 'should-be-rejected' }),
      }),
      env
    );
    assert.equal(secretRes.status, 400);

    const okRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/settings', {
        method: 'PATCH',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          enabled: true,
          targetGroupId: 'C_TARGET_9',
          bridgeUrl: 'https://bridge.example.test/',
        }),
      }),
      env
    );
    assert.equal(okRes.status, 200);
    SecondaryBotSettingsPatchResponseSchema.parse(await okRes.json());
    assert.equal(db.tables.settings.get('secondary_bot_enabled'), '1');
    assert.equal(db.tables.settings.get('secondary_bot_target'), 'C_TARGET_9');
    assert.equal(db.tables.settings.get('secondary_bot_url'), 'https://bridge.example.test/');

    const settingsAudit = db.tables.audit_logs.filter(
      (row) => row.action === 'secondary_bot_settings'
    );
    assert.equal(settingsAudit.length, 1);
    assert.equal(settingsAudit[0].actor_user_id, 'U_ADMIN_PATCH');
    assert.equal(settingsAudit[0].target, 'secondary_bot');
    assert.deepEqual(JSON.parse(settingsAudit[0].detail).fields, [
      'enabled',
      'targetGroupId',
      'bridgeUrl',
    ]);
    assert.equal(String(settingsAudit[0].detail).includes(BRIDGE_TOKEN), false);

    const settingsRes = await app.fetch(
      new Request('https://morrow.test/api/settings', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    const settings = await settingsRes.json();
    assert.equal(settings.data.secondary_bot_enabled, true);
    assert.equal(settings.data.secondary_bot_url, 'https://bridge.example.test/');
    assert.equal(settings.data.has_secondary_bot_token, true);
    assert.equal(JSON.stringify(settings).includes(BRIDGE_TOKEN), false);

    const clearRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/settings', {
        method: 'PATCH',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ enabled: false, targetGroupId: null, bridgeUrl: null }),
      }),
      env
    );
    assert.equal(clearRes.status, 200);
    assert.equal(db.tables.settings.get('secondary_bot_enabled'), '0');
    assert.equal(db.tables.settings.get('secondary_bot_target'), '');
    assert.equal(db.tables.settings.get('secondary_bot_url'), '');
  });

  it('rejects http, loopback, private, link-local, and credentialed bridge URLs in PATCH settings', async () => {
    addDbAdmin(db, 'U_ADMIN_BAD_URL');
    const admin = await createSession(env, {
      userId: 'U_ADMIN_BAD_URL',
      displayName: 'Admin',
      isAdmin: true,
    });
    const invalidUrls = [
      'http://bridge.example.test',
      'http://127.0.0.1:8989',
      'https://127.0.0.1',
      'https://10.0.0.5',
      'https://172.16.0.1',
      'https://192.168.1.10',
      'https://169.254.169.254',
      'https://localhost',
      'https://bridge.local',
      'https://bridge.internal',
      'https://[::1]',
      'https://user:pass@bridge.example.test',
    ];
    for (const url of invalidUrls) {
      const res = await app.fetch(
        new Request('https://morrow.test/api/secondary-bot/settings', {
          method: 'PATCH',
          headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ bridgeUrl: url }),
        }),
        env
      );
      assert.equal(res.status, 400, `expected 400 for ${url}`);
      const json = await res.json();
      assert.equal(json.success, false);
      assert.equal(json.code, 'VALIDATION_ERROR');
    }
    assert.equal(db.tables.settings.get('secondary_bot_url'), '');
    assert.equal(db.tables.audit_logs.length, 0);
  });

  it('locks bridge URL edits when SECONDARY_BOT_URL env var is set and prefers env over D1', async () => {
    const lockedEnv = makeEnv(db, {
      SECONDARY_BOT_TOKEN: BRIDGE_TOKEN,
      SECONDARY_BOT_URL: 'https://locked.example.test',
    });
    db.tables.settings.set('secondary_bot_enabled', '1');
    db.tables.settings.set('secondary_bot_url', 'https://db.example.test');
    invalidateSettingsCache();
    addDbAdmin(db, 'U_ADMIN_LOCKED');
    const admin = await createSession(lockedEnv, {
      userId: 'U_ADMIN_LOCKED',
      displayName: 'Admin',
      isAdmin: true,
    });

    const lockRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/settings', {
        method: 'PATCH',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ bridgeUrl: 'https://other.example.test' }),
      }),
      lockedEnv
    );
    assert.equal(lockRes.status, 400);
    const lockJson = await lockRes.json();
    assert.equal(lockJson.success, false);
    assert.equal(lockJson.code, 'BRIDGE_URL_ENV_LOCKED');
    assert.equal(db.tables.settings.get('secondary_bot_url'), 'https://db.example.test');

    const combinedRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/settings', {
        method: 'PATCH',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ enabled: false, targetGroupId: 'C_OTHER', bridgeUrl: 'https://other.example.test' }),
      }),
      lockedEnv
    );
    assert.equal(combinedRes.status, 400);
    assert.equal((await combinedRes.json()).code, 'BRIDGE_URL_ENV_LOCKED');
    assert.equal(db.tables.settings.get('secondary_bot_enabled'), '1');
    assert.equal(db.tables.settings.get('secondary_bot_target'), '');

    const allowedRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/settings', {
        method: 'PATCH',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ enabled: true, targetGroupId: 'C_ENV_TARGET' }),
      }),
      lockedEnv
    );
    assert.equal(allowedRes.status, 200);
    assert.equal(db.tables.settings.get('secondary_bot_target'), 'C_ENV_TARGET');

    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      return jsonResponse({
        success: true,
        data: {
          online: true,
          status: 'online',
          login_status: 'logged_in',
          user: { displayName: '副帳號', mid: 'U_bot_1' },
          error: null,
          deviceProfile: 'chrome',
        },
      });
    };
    const statusRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: authHeaders(admin.token),
      }),
      lockedEnv
    );
    assert.equal(statusRes.status, 200);
    assert.deepEqual(seen, ['https://locked.example.test/status']);
  });

  it('proxies login-qr, poll-status, groups, logout, trigger, send, unsend and enforces admin auth', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);
    const student = await createSession(env, {
      userId: 'U_STUDENT_SEC',
      displayName: 'Student',
      isAdmin: false,
    });
    await upsertLineGroupMember(env, 'C_MAIN_GROUP', 'U_STUDENT_SEC');

    const calls = [];
    globalThis.fetch = async (url, init) => {
      const pathname = new URL(String(url)).pathname;
      calls.push({ pathname, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (pathname === '/login-qr') {
        return jsonResponse({
          success: true,
          data: {
            status: 'waiting_scan',
            url: 'https://qr.example.test/abc',
            qrDataUrl: 'data:image/png;base64,AAAA',
            pin: '1234',
            error: null,
            user: null,
            deviceProfile: 'chrome',
          },
        });
      }
      if (pathname === '/qr-status') {
        return jsonResponse({
          success: true,
          data: {
            status: 'logged_in',
            url: null,
            qrDataUrl: null,
            pin: null,
            error: null,
            user: { displayName: '副帳號', mid: 'U_bot_1' },
            deviceProfile: 'chrome',
          },
        });
      }
      if (pathname === '/groups') {
        return jsonResponse({
          success: true,
          data: [{ id: 'C_SEC_GROUP', name: '班級群組' }],
        });
      }
      if (pathname === '/logout') return jsonResponse({ success: true, data: { success: true } });
      if (pathname === '/trigger') {
        return jsonResponse({
          success: true,
          data: {
            success: true,
            target: 'C_SEC_GROUP',
            unsendAfterMs: 2500,
            result: { messageId: 'msg_trigger_1', chatName: '班級群組' },
          },
        });
      }
      if (pathname === '/send') {
        return jsonResponse({
          success: true,
          data: {
            success: true,
            messageId: 'msg_send_1',
            chatId: 'C_SEC_GROUP',
            chatName: '班級群組',
            message: '@All 測試',
            deviceProfile: 'chrome',
          },
        });
      }
      if (pathname === '/unsend') {
        return jsonResponse({ success: true, data: { unsent: true } });
      }
      return jsonResponse({ success: false, error: 'not found' }, 404);
    };

    // Auth guards
    const qrAnon = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/login-qr', { method: 'POST' }),
      env
    );
    assert.equal(qrAnon.status, 401);
    const sendStudent = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/send', {
        method: 'POST',
        headers: authHeaders(student.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ message: 'hi' }),
      }),
      env
    );
    assert.equal(sendStudent.status, 403);

    const qrGetRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/login-qr', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(qrGetRes.status, 404);

    const qrRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/login-qr?force=1', {
        method: 'POST',
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(qrRes.status, 200);
    assert.equal(qrRes.headers.get('cache-control')?.includes('no-store'), true);
    const qrJson = SecondaryBotQrResponseSchema.parse(await qrRes.json());
    assert.equal(qrJson.data.status, 'waiting_scan');
    assert.equal(qrJson.data.pin, '1234');

    const pollRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/poll-status', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    const pollJson = SecondaryBotQrResponseSchema.parse(await pollRes.json());
    assert.equal(pollJson.data.status, 'logged_in');
    assert.equal(pollJson.data.user?.displayName, '副帳號');

    const groupsRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/groups', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    const groupsJson = SecondaryBotGroupsResponseSchema.parse(await groupsRes.json());
    assert.deepEqual(groupsJson.data, [{ id: 'C_SEC_GROUP', name: '班級群組' }]);

    const logoutRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/logout', {
        method: 'POST',
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(logoutRes.status, 200);
    const logoutJson = await logoutRes.json();
    assert.equal(SecondaryBotLogoutResponseSchema.parse(logoutJson).data.success, true);
    assert.equal(JSON.stringify(logoutJson).includes(BRIDGE_TOKEN), false);
    assert.ok(
      db.tables.audit_logs.some(
        (row) => row.action === 'secondary_bot_login_qr' && row.actor_user_id === 'U_ADMIN_SEC_1'
      )
    );
    assert.ok(
      db.tables.audit_logs.some(
        (row) => row.action === 'secondary_bot_logout' && row.actor_user_id === 'U_ADMIN_SEC_1'
      )
    );

    const triggerRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/trigger', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      }),
      env
    );
    assert.equal(triggerRes.status, 200);
    const triggerJson = SecondaryBotTriggerResponseSchema.parse(await triggerRes.json());
    assert.equal(triggerJson.data.target, 'C_SEC_GROUP');
    assert.equal(triggerJson.data.messageId, 'msg_trigger_1');
    const triggerAudit = db.tables.audit_logs.find(
      (row) => row.action === 'secondary_bot_trigger'
    );
    assert.ok(triggerAudit);
    assert.equal(triggerAudit.actor_user_id, 'U_ADMIN_SEC_1');
    assert.equal(triggerAudit.target, 'C_SEC_GROUP');
    assert.deepEqual(JSON.parse(triggerAudit.detail), { skipped: false });

    const sendRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          message: '測試',
          mentionType: 'all',
          unsendAfterMs: 3000,
        }),
      }),
      env
    );
    assert.equal(sendRes.status, 200);
    const sendJson = SecondaryBotSendResponseSchema.parse(await sendRes.json());
    assert.equal(sendJson.data.messageId, 'msg_send_1');
    assert.equal(sendJson.data.deduplicated, false);
    const sendAudit = db.tables.audit_logs.find((row) => row.action === 'secondary_bot_send');
    assert.ok(sendAudit);
    assert.equal(sendAudit.actor_user_id, 'U_ADMIN_SEC_1');
    assert.equal(sendAudit.target, 'C_SEC_GROUP');
    assert.deepEqual(JSON.parse(sendAudit.detail), { messageLength: 2, unsendAfterMs: 3000 });
    // Audit never stores the message content itself.
    assert.equal(String(sendAudit.detail).includes('測試'), false);

    const unsendRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/unsend', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ messageId: 'msg_send_1' }),
      }),
      env
    );
    assert.equal(unsendRes.status, 200);
    const unsendJson = SecondaryBotUnsendResponseSchema.parse(await unsendRes.json());
    assert.equal(unsendJson.data.unsent, true);
    const unsendAudit = db.tables.audit_logs.find(
      (row) => row.action === 'secondary_bot_unsend'
    );
    assert.ok(unsendAudit);
    assert.equal(unsendAudit.actor_user_id, 'U_ADMIN_SEC_1');
    assert.equal(unsendAudit.target, 'msg_send_1');

    const qrCall = calls.find((c) => c.pathname === '/login-qr');
    assert.equal(qrCall.method, 'POST');
    assert.deepEqual(qrCall.body, { force: true });
    const triggerCall = calls.find((c) => c.pathname === '/trigger');
    assert.deepEqual(triggerCall.body, { target: 'C_SEC_GROUP', force: true });
    const sendCall = calls.find((c) => c.pathname === '/send');
    assert.equal(sendCall.body.target, 'C_SEC_GROUP');
    assert.equal(sendCall.body.mentionType, 'all');
    assert.equal(sendCall.body.unsendAfterMs, 3000);
    const unsendCall = calls.find((c) => c.pathname === '/unsend');
    assert.deepEqual(unsendCall.body, { messageId: 'msg_send_1' });

    const unknownRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/unknown', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(unknownRes.status, 404);
    const unknownJson = await unknownRes.json();
    assert.equal(unknownJson.success, false);
    assert.equal(unknownJson.code, 'NOT_FOUND');
  });

  it('maps bridge errors to 502, rejects disabled/skipped/not-configured cases, and redacts secrets', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);

    globalThis.fetch = async () =>
      jsonResponse({ success: false, error: `boom token=${BRIDGE_TOKEN}` }, 500);
    const failRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/trigger', {
        method: 'POST',
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(failRes.status, 502);
    const failText = await failRes.text();
    assert.equal(failText.includes(BRIDGE_TOKEN), false);
    const failJson = JSON.parse(failText);
    assert.equal(failJson.code, 'SECONDARY_BOT_BRIDGE_ERROR');

    globalThis.fetch = async () =>
      jsonResponse({ success: true, data: { skipped: true, reason: 'secondary_bot_disabled' } });
    const skipRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/trigger', {
        method: 'POST',
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(skipRes.status, 400);
    const skipJson = await skipRes.json();
    assert.equal(skipJson.code, 'SECONDARY_BOT_SKIPPED');
    // Failed / skipped trigger attempts are not audited as successful triggers.
    assert.equal(
      db.tables.audit_logs.filter((row) => row.action === 'secondary_bot_trigger').length,
      0
    );

    db.tables.settings.set('secondary_bot_enabled', '0');
    invalidateSettingsCache();
    const disabledRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ message: 'hi' }),
      }),
      env
    );
    assert.equal(disabledRes.status, 400);
    const disabledJson = await disabledRes.json();
    assert.equal(disabledJson.code, 'SECONDARY_BOT_DISABLED');

    db.tables.settings.set('secondary_bot_enabled', '1');
    db.tables.settings.set('secondary_bot_url', '');
    invalidateSettingsCache();
    const notConfiguredRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/groups', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(notConfiguredRes.status, 503);
    const notConfiguredJson = await notConfiguredRes.json();
    assert.equal(notConfiguredJson.code, 'SECONDARY_BOT_NOT_CONFIGURED');
  });

  it('daily reminder tries secondary bridge first, then falls back to official push', async () => {
    db.tables.settings.set('secondary_bot_enabled', '1');
    db.tables.settings.set('secondary_bot_target', 'C_SEC_GROUP');
    db.tables.settings.set('line_group_id', 'C_MAIN_GROUP');
    db.tables.settings.set('secondary_bot_url', BRIDGE_URL);
    invalidateSettingsCache();

    const calls = [];
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      calls.push({ href, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (href.startsWith(BRIDGE_URL)) {
        return jsonResponse({
          success: true,
          data: {
            success: true,
            target: 'C_SEC_GROUP',
            unsendAfterMs: 2500,
            result: { messageId: 'msg_1', chatName: '班級群組' },
          },
        });
      }
      if (href.includes('api.line.me/v2/bot/message/push')) return jsonResponse({});
      return jsonResponse({ daily: { time: ['2026-09-23'], weather_code: [1], temperature_2m_max: [28], temperature_2m_min: [22], precipitation_probability_max: [10] } });
    };

    const res = await sendDailyReminder(env, {
      referenceDate: new Date('2026-09-22T10:00:00.000Z'),
      targetDate: '2026-09-23',
    });
    assert.equal(res.skipped, false);
    if (res.skipped) return;
    assert.equal(res.targetGroupId, 'C_SEC_GROUP');
    assert.match(res.message, /副帳號/);
    assert.equal(calls.filter((c) => c.href.includes('api.line.me')).length, 0);
    const bridgeCall = calls.find((c) => c.href === `${BRIDGE_URL}/trigger`);
    assert.ok(bridgeCall);
    assert.equal(bridgeCall.body.target, 'C_SEC_GROUP');
    assert.equal(bridgeCall.body.force, true);
    assert.equal(db.tables.settings.get('last_daily_schedule_date'), '2026-09-22');

    // Fallback: bridge fails -> official LINE push is used
    db.tables.settings.set('secondary_bot_enabled', '1');
    db.tables.settings.set('secondary_bot_target', 'C_SEC_GROUP');
    db.tables.settings.set('secondary_bot_url', BRIDGE_URL);
    db.tables.settings.delete('last_daily_schedule_date');
    invalidateSettingsCache();
    calls.length = 0;
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      calls.push({ href, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (href.startsWith(BRIDGE_URL)) {
        return jsonResponse({ success: false, error: 'bridge down' }, 500);
      }
      if (href.includes('api.line.me/v2/bot/message/push')) return jsonResponse({});
      return jsonResponse({ daily: { time: ['2026-09-23'], weather_code: [1], temperature_2m_max: [28], temperature_2m_min: [22], precipitation_probability_max: [10] } });
    };

    const fallback = await sendDailyReminder(env, {
      referenceDate: new Date('2026-09-22T10:00:00.000Z'),
      targetDate: '2026-09-23',
    });
    assert.equal(fallback.skipped, false);
    if (fallback.skipped) return;
    assert.equal(fallback.targetGroupId, 'C_MAIN_GROUP');
    assert.equal(calls.filter((c) => c.href === `${BRIDGE_URL}/trigger`).length, 1);
    assert.equal(calls.filter((c) => c.href.includes('api.line.me/v2/bot/message/push')).length, 1);
  });

  it('admin manual reminder send forces official push and skips the secondary bridge', async () => {
    const { admin } = await setupBridgeConfigured(db, env, app);
    const calls = [];
    globalThis.fetch = async (url) => {
      const href = String(url);
      calls.push(href);
      if (href.includes('api.line.me/v2/bot/message/push')) return jsonResponse({});
      return jsonResponse({ daily: { time: ['2026-09-23'], weather_code: [1], temperature_2m_max: [28], temperature_2m_min: [22], precipitation_probability_max: [10] } });
    };

    const res = await app.fetch(
      new Request('https://morrow.test/api/reminder/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ date: '2026-09-23', targetGroupId: 'C_MAIN_GROUP' }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(calls.some((u) => u.startsWith(BRIDGE_URL)), false);
    assert.equal(calls.filter((u) => u.includes('api.line.me/v2/bot/message/push')).length, 1);
  });
});

describe('secondary bot bridge client (unit)', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('never uses redirect:"error" and explains the Workers compat flag', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(
      path.join(here, '..', 'worker', 'src', 'services', 'secondaryBotBridge.ts'),
      'utf8'
    );
    assert.equal(
      /redirect\s*:\s*['"]error['"]/.test(src),
      false,
      'Workers throws TypeError for redirect:"error"; use "manual" instead'
    );
    assert.match(src, /redirect:\s*'manual'/);
    assert.match(src, /fetch_redirect_error/);
  });

  it('uses cold-start tolerant bridge timeouts', () => {
    assert.deepEqual(BRIDGE_TIMEOUTS, { status: 15_000, loginQr: 20_000, default: 15_000 });
    assert.ok(BRIDGE_TIMEOUTS.loginQr < 30_000);
    assert.ok(BRIDGE_TIMEOUTS.default < 30_000);
  });

  it('uses manual redirects and rejects 3xx responses without leaking Location or refetching', async () => {
    let calls = 0;
    let seenInit = null;
    globalThis.fetch = async (_url, init) => {
      calls += 1;
      seenInit = init;
      return new Response(null, {
        status: 302,
        headers: { location: `https://evil.example/steal?token=${BRIDGE_TOKEN}` },
      });
    };

    const result = await bridgeGetStatus(bridgeConfig());
    assert.equal(result.ok, false);
    assert.equal(result.code, 'SECONDARY_BOT_BRIDGE_ERROR');
    assert.equal(result.reason, 'redirect');
    assert.match(result.error, /重新導向/);
    assert.equal(result.error.includes('evil.example'), false);
    assert.equal(result.error.includes(BRIDGE_TOKEN), false);
    assert.equal(calls, 1);
    assert.equal(seenInit.redirect, 'manual');
    assert.equal(seenInit.credentials, 'omit');
  });

  it('classifies Render 429 hibernate responses as waking', async () => {
    globalThis.fetch = async () =>
      new Response('Too Many Requests', {
        status: 429,
        headers: { 'x-render-routing': 'hibernate-rate-limited' },
      });

    const result = await bridgeGetStatus(bridgeConfig());
    assert.equal(result.ok, false);
    assert.equal(result.code, 'SECONDARY_BOT_WAKING');
    assert.equal(result.reason, 'waking');
    assert.match(result.error, /休眠中喚醒/);
    assert.equal(result.error.includes(BRIDGE_TOKEN), false);
  });

  it('keeps the bridge JSON rate-limit message for our own JSON 429 responses', async () => {
    globalThis.fetch = async () =>
      jsonResponse(
        { success: false, error: '請求過於頻繁，請稍後再試', code: 'RATE_LIMITED' },
        429
      );

    const result = await bridgeGetStatus(bridgeConfig());
    assert.equal(result.ok, false);
    assert.equal(result.code, 'SECONDARY_BOT_BRIDGE_ERROR');
    assert.equal(result.reason, 'http');
    assert.match(result.error, /請求過於頻繁/);
    assert.equal(/休眠|喚醒/.test(result.error), false);
  });

  it('classifies non-JSON 502/503/504 gateway pages as waking', async () => {
    for (const status of [502, 503, 504]) {
      globalThis.fetch = async () =>
        new Response('<html><body>Service Unavailable</body></html>', {
          status,
          headers: { 'Content-Type': 'text/html' },
        });
      const result = await bridgeGetStatus(bridgeConfig());
      assert.equal(result.ok, false, `HTTP ${status}`);
      assert.equal(result.code, 'SECONDARY_BOT_WAKING', `HTTP ${status}`);
      assert.equal(result.reason, 'waking', `HTTP ${status}`);
      assert.match(result.error, new RegExp(`HTTP ${status}`));
      assert.match(result.error, /休眠喚醒中/);
    }
  });

  it('keeps the bridge JSON error message for JSON 503 responses', async () => {
    globalThis.fetch = async () => jsonResponse({ success: false, error: '忙碌中' }, 503);
    const result = await bridgeGetStatus(bridgeConfig());
    assert.equal(result.ok, false);
    assert.equal(result.code, 'SECONDARY_BOT_BRIDGE_ERROR');
    assert.equal(result.reason, 'http');
    assert.match(result.error, /副帳號橋接服務回傳錯誤：忙碌中/);
  });

  it('classifies 403/401 SECONDARY_BOT_DISABLED envelopes as disabled, not auth or waking', async () => {
    globalThis.fetch = async () =>
      jsonResponse(
        { success: false, error: '副帳號功能已停用', code: 'SECONDARY_BOT_DISABLED' },
        403
      );
    const forbidden = await bridgeGetStatus(bridgeConfig());
    assert.equal(forbidden.ok, false);
    assert.equal(forbidden.code, 'SECONDARY_BOT_DISABLED');
    assert.equal(forbidden.reason, 'disabled');
    assert.equal(forbidden.error, '副帳號功能已停用');
    assert.equal(/驗證失敗|喚醒/.test(forbidden.error), false);

    // A 401 whose envelope explicitly carries the disabled code is also disabled.
    globalThis.fetch = async () =>
      jsonResponse(
        { success: false, error: '副帳號功能已停用：無法確認開關狀態', code: 'SECONDARY_BOT_DISABLED' },
        401
      );
    const unauthorizedDisabled = await bridgeGetStatus(bridgeConfig());
    assert.equal(unauthorizedDisabled.ok, false);
    assert.equal(unauthorizedDisabled.code, 'SECONDARY_BOT_DISABLED');
    assert.equal(unauthorizedDisabled.reason, 'disabled');
    assert.equal(unauthorizedDisabled.error, '副帳號功能已停用：無法確認開關狀態');

    // Missing error falls back to the default message; an echoed token is redacted.
    globalThis.fetch = async () =>
      jsonResponse({ success: false, code: 'SECONDARY_BOT_DISABLED' }, 403);
    const fallback = await bridgeGetStatus(bridgeConfig());
    assert.equal(fallback.ok, false);
    assert.equal(fallback.code, 'SECONDARY_BOT_DISABLED');
    assert.equal(fallback.error, '副帳號功能已停用');

    globalThis.fetch = async () =>
      jsonResponse(
        { success: false, error: `token=${BRIDGE_TOKEN}`, code: 'SECONDARY_BOT_DISABLED' },
        403
      );
    const redacted = await bridgeGetStatus(bridgeConfig());
    assert.equal(redacted.ok, false);
    assert.equal(redacted.code, 'SECONDARY_BOT_DISABLED');
    assert.equal(redacted.error.includes(BRIDGE_TOKEN), false);
    assert.match(redacted.error, /\[redacted\]/);

    // A plain 403 without the disabled code keeps the existing auth-failure mapping.
    globalThis.fetch = async () =>
      jsonResponse({ success: false, error: 'forbidden', code: 'FORBIDDEN' }, 403);
    const auth = await bridgeGetStatus(bridgeConfig());
    assert.equal(auth.ok, false);
    assert.equal(auth.code, 'SECONDARY_BOT_BRIDGE_ERROR');
    assert.equal(auth.reason, 'auth');
    assert.match(auth.error, /驗證失敗/);
  });

  it('redacts a bearer token echoed in a bridge JSON error', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ success: false, error: `boom token=${BRIDGE_TOKEN}` }, 500);
    const result = await bridgeGetStatus(bridgeConfig());
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'http');
    assert.equal(result.error.includes(BRIDGE_TOKEN), false);
    assert.match(result.error, /\[redacted\]/);
  });

  it('adds a free-tier wake hint to network failures and catches synchronous fetch throws', async () => {
    globalThis.fetch = async () => {
      throw new TypeError('network down');
    };
    const rejected = await bridgeGetStatus(bridgeConfig());
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'SECONDARY_BOT_BRIDGE_ERROR');
    assert.equal(rejected.reason, 'network');
    assert.match(rejected.error, /無法連線到副帳號橋接服務/);
    assert.match(rejected.error, /休眠/);
    assert.match(rejected.error, /喚醒/);

    // Workers runtime can throw synchronously for rejected init values; the
    // try/catch around fetch must turn that into a failure result, not a throw.
    globalThis.fetch = () => {
      throw new TypeError('Invalid redirect value');
    };
    const threwSync = await bridgeGetStatus(bridgeConfig());
    assert.equal(threwSync.ok, false);
    assert.equal(threwSync.reason, 'network');
  });

  it('classifies AbortError aborts as timeouts', async () => {
    globalThis.fetch = async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    const result = await bridgeGetStatus(bridgeConfig());
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'timeout');
    assert.equal(result.error, '副帳號橋接服務回應逾時，請稍後再試');
  });
});

describe('server/bridge-server.js', () => {
  it('passes node --check syntax validation', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const target = path.join(here, '..', 'server', 'bridge-server.js');
    execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' });
  });

  it('strips non-undici dispatchers so secondaryBot fetches stop failing with fetch failed', async () => {
    const { installFetchDispatcherCompat } = bridgeServerModule;
    assert.equal(typeof installFetchDispatcherCompat, 'function');
    const seen = [];
    const fakeTarget = {
      fetch(input, init) {
        seen.push({ input, init });
        return Promise.resolve({ ok: true, status: 200 });
      },
    };
    assert.equal(installFetchDispatcherCompat(fakeTarget), true);
    assert.equal(installFetchDispatcherCompat(fakeTarget), false, 'idempotent');

    // Node http(s).Agent passed as `dispatcher` (no .dispatch method) is dropped.
    const headers = { 'x-line-application': 'DESKTOPMAC' };
    await fakeTarget.fetch('https://line.me/R/', {
      method: 'GET',
      headers,
      dispatcher: { keepAlive: true },
    });
    assert.equal(seen.length, 1);
    assert.equal('dispatcher' in seen[0].init, false);
    assert.equal(seen[0].init.headers, headers);
    assert.equal(seen[0].init.method, 'GET');

    // Real undici dispatchers (with .dispatch) are preserved.
    const dispatcher = { dispatch() {} };
    await fakeTarget.fetch('https://line.me/R/', { dispatcher });
    assert.equal(seen[1].init.dispatcher, dispatcher);
  });

  it('derives the client IP from Cloudflare headers before the Render XFF chain', () => {
    const { getClientIp } = bridgeServerModule;
    const makeReq = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers });

    // Loopback peer = local tunnel: cf-connecting-ip is trusted.
    assert.equal(
      getClientIp(makeReq('127.0.0.1', { 'cf-connecting-ip': '203.0.113.5' })),
      '203.0.113.5'
    );
    // Without TRUST_PROXY no header is trusted, cf-connecting-ip included.
    assert.equal(
      getClientIp(makeReq('10.0.0.2', { 'cf-connecting-ip': '203.0.113.5' }), false),
      '10.0.0.2'
    );
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', {
          'true-client-ip': '203.0.113.6',
          'x-real-ip': '203.0.113.7',
          'x-forwarded-for': '198.51.100.9, 203.0.113.8',
        }),
        false
      ),
      '10.0.0.2'
    );
    // Render sits behind Cloudflare: the last XFF entry is the Render proxy
    // (10.x), not the client. The unforgeable client IP is cf-connecting-ip.
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', {
          'cf-connecting-ip': '203.0.113.5',
          'x-forwarded-for': '198.51.100.9, 203.0.113.7, 104.23.160.178, 10.21.157.68',
        }),
        true
      ),
      '203.0.113.5'
    );
    // Priority without cf-connecting-ip: true-client-ip, x-real-ip, last XFF.
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', {
          'true-client-ip': '203.0.113.10',
          'x-real-ip': '203.0.113.11',
          'x-forwarded-for': '198.51.100.9, 203.0.113.7',
        }),
        true
      ),
      '203.0.113.10'
    );
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', {
          'x-real-ip': '203.0.113.11',
          'x-forwarded-for': '198.51.100.9, 203.0.113.7',
        }),
        true
      ),
      '203.0.113.11'
    );
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', { 'x-forwarded-for': '198.51.100.9, 203.0.113.7' }),
        true
      ),
      '203.0.113.7'
    );
    assert.equal(getClientIp(makeReq('10.0.0.2', {}), true), '10.0.0.2');
  });

  it('requires a bridge token, enforces bearer auth, and shapes mention payloads', async () => {
    assert.throws(() => createBridgeServer({ token: '' }));

    const calls = [];
    const bot = {
      async checkSecondaryBotStatus() {
        return {
          online: true,
          status: 'online',
          login_status: 'logged_in',
          user: { displayName: '副帳號', mid: 'U_bot_1' },
          error: null,
          deviceProfile: 'chrome',
        };
      },
      async startSecondaryBotQrLogin(force) {
        calls.push(['login-qr', force]);
        return {
          status: 'waiting_scan',
          url: 'https://qr.example.test/abc',
          qrDataUrl: 'data:image/png;base64,AAAA',
          pin: '1234',
          user: null,
          deviceProfile: 'chrome',
        };
      },
      async getSecondaryBotQrStatus() {
        return { status: 'waiting_pin', pin: '1234', user: null, deviceProfile: 'chrome' };
      },
      async getSecondaryBotJoinedGroups() {
        return [{ id: 'C1', name: '班級群組' }];
      },
      async logoutSecondaryBot() {
        return { success: true };
      },
      async triggerScheduleViaSecondaryBot(options) {
        calls.push(['trigger', options]);
        return {
          success: true,
          target: options.target || 'C1',
          unsendAfterMs: 2500,
          result: { messageId: 'm1', chatName: '班級群組' },
        };
      },
      async sendViaSecondaryBot(target, message, options) {
        calls.push(['send', { target, message, options }]);
        return {
          success: true,
          messageId: 'm2',
          chatId: target,
          chatName: '班級群組',
          message,
          deviceProfile: 'chrome',
        };
      },
      async unsendSecondaryBotMessage(messageId) {
        calls.push(['unsend', messageId]);
        return true;
      },
      async resolveSecondaryBotTarget() {
        return 'C1';
      },
    };

    const server = createBridgeServer({
      token: BRIDGE_TOKEN,
      bot,
      logger: { log() {}, error() {} },
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const anon = await fetch(`${base}/status`);
      assert.equal(anon.status, 401);
      assert.equal((await anon.json()).success, false);

      // Health probes stay public (Render health checks carry no bridge token).
      const anonHealth = await fetch(`${base}/health`);
      assert.equal(anonHealth.status, 200);
      assert.equal((await anonHealth.json()).data.ok, true);

      const wrong = await fetch(`${base}/status`, {
        headers: { Authorization: 'Bearer wrong-token' },
      });
      assert.equal(wrong.status, 401);

      const health = await fetch(`${base}/health`, {
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      });
      assert.equal(health.status, 200);
      assert.equal((await health.json()).data.ok, true);

      const status = await fetch(`${base}/status`, {
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      });
      assert.equal(status.status, 200);
      const statusJson = await status.json();
      assert.equal(statusJson.data.online, true);
      assert.equal(statusJson.data.user.displayName, '副帳號');

      const qr = await fetch(`${base}/login-qr`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BRIDGE_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ force: true }),
      });
      assert.equal(qr.status, 200);
      assert.equal((await qr.json()).data.status, 'waiting_scan');
      assert.equal(calls.find((c) => c[0] === 'login-qr')[1], true);

      const trigger = await fetch(`${base}/trigger`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BRIDGE_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ target: 'C1' }),
      });
      const triggerJson = await trigger.json();
      assert.equal(triggerJson.data.target, 'C1');
      assert.equal(triggerJson.data.unsendAfterMs, 2500);

      const sendAll = await fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BRIDGE_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ target: 'C1', message: '哈囉', mentionType: 'all' }),
      });
      assert.equal(sendAll.status, 200);
      const allCall = calls.filter((c) => c[0] === 'send').at(-1)[1];
      assert.equal(allCall.message, '@All 哈囉');
      assert.deepEqual(allCall.options.mentions, [{ start: 0, end: 4, all: true }]);

      const sendUser = await fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BRIDGE_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          target: 'C1',
          message: '點名',
          mentionType: 'user',
          mentionMid: 'uABCDEF',
          mentionName: '小明',
          unsendAfterMs: 1000,
        }),
      });
      assert.equal(sendUser.status, 200);
      const userCall = calls.filter((c) => c[0] === 'send').at(-1)[1];
      assert.equal(userCall.message, '@小明 點名');
      assert.deepEqual(userCall.options.mentions, [
        { start: 0, end: 3, name: '小明', mid: 'uabcdef' },
      ]);
      assert.equal(userCall.options.mentionName, '小明');
      assert.equal(userCall.options.unsendAfterMs, 1000);

      const unsend = await fetch(`${base}/unsend`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BRIDGE_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ messageId: 'm2' }),
      });
      assert.equal(unsend.status, 200);
      assert.equal((await unsend.json()).data.unsent, true);

      const missing = await fetch(`${base}/missing`, {
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      });
      assert.equal(missing.status, 404);

      const wrongMethod = await fetch(`${base}/status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      });
      assert.equal(wrongMethod.status, 405);

      const badJson = await fetch(`${base}/send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
        body: '{not-json',
      });
      assert.equal(badJson.status, 400);

      const oversized = await fetch(`${base}/send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
        body: JSON.stringify({ message: 'x'.repeat(70 * 1024) }),
      });
      assert.equal(oversized.status, 413);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('returns 429 after too many unauthorized attempts from the same client', async () => {
    const server = createBridgeServer({
      token: BRIDGE_TOKEN,
      bot: {},
      logger: { log() {}, error() {} },
      getSetting: async () => null,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      for (let i = 0; i < 20; i += 1) {
        const res = await fetch(`${base}/status`, {
          headers: { Authorization: 'Bearer wrong-token' },
        });
        assert.equal(res.status, 401, `attempt ${i + 1} should be 401`);
        await res.arrayBuffer();
      }
      const limited = await fetch(`${base}/status`, {
        headers: { Authorization: 'Bearer wrong-token' },
      });
      assert.equal(limited.status, 429);
      const retryAfter = limited.headers.get('retry-after');
      assert.ok(retryAfter && Number(retryAfter) >= 1);
      const body = await limited.json();
      assert.equal(body.success, false);
      assert.equal(body.code, 'RATE_LIMITED');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('rate-limits each Cloudflare client IP separately despite the Render XFF chain', async () => {
    const bot = {
      async checkSecondaryBotStatus() {
        return { online: false, status: 'offline', login_status: 'idle', user: null, error: null };
      },
    };
    const server = createBridgeServer({
      token: BRIDGE_TOKEN,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async () => null,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    const renderHeaders = (clientIp) => ({
      'cf-connecting-ip': clientIp,
      'x-forwarded-for': `198.51.100.9, ${clientIp}, 104.23.160.178, 10.21.157.68`,
    });
    try {
      // One noisy client exhausts its own 120/min bucket via the public health probe.
      for (let i = 0; i < 125; i += 1) {
        const res = await fetch(`${base}/health`, { headers: renderHeaders('203.0.113.50') });
        assert.equal(res.status, i < 120 ? 200 : 429, `health ${i + 1}`);
        await res.arrayBuffer();
      }
      // A different cf-connecting-ip still has a fresh bucket, so the Worker's
      // /status request is not punished by the noisy client.
      const otherClient = await fetch(`${base}/status`, {
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}`, ...renderHeaders('203.0.113.51') },
      });
      assert.equal(otherClient.status, 200);
      await otherClient.arrayBuffer();
      // The noisy client itself stays limited.
      const sameClient = await fetch(`${base}/health`, {
        headers: renderHeaders('203.0.113.50'),
      });
      assert.equal(sameClient.status, 429);
      await sameClient.arrayBuffer();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('blocks state-changing routes with 403 when secondary_bot_enabled is explicitly 0', async () => {
    const bot = {
      async sendViaSecondaryBot() {
        throw new Error('should not be called when disabled');
      },
    };
    const server = createBridgeServer({
      token: BRIDGE_TOKEN,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async (key) => (key === 'secondary_bot_enabled' ? '0' : null),
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const health = await fetch(`${base}/health`, {
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      });
      assert.equal(health.status, 200);
      await health.arrayBuffer();

      const send = await fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BRIDGE_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message: 'hi' }),
      });
      assert.equal(send.status, 403);
      const body = await send.json();
      assert.equal(body.success, false);
      assert.equal(body.code, 'SECONDARY_BOT_DISABLED');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('fails closed (403) and logs when reading the local setting throws', async () => {
    const bot = {
      async sendViaSecondaryBot() {
        throw new Error('should not be called when the setting read fails');
      },
    };
    const logs = [];
    const server = createBridgeServer({
      token: BRIDGE_TOKEN,
      bot,
      logger: {
        log(line) {
          logs.push(String(line));
        },
        error(line) {
          logs.push(String(line));
        },
      },
      getSetting: async () => {
        throw new Error('sqlite unavailable');
      },
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const health = await fetch(`${base}/health`, {
        headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      });
      assert.equal(health.status, 200);
      await health.arrayBuffer();

      const send = await fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BRIDGE_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message: 'hi' }),
      });
      assert.equal(send.status, 403);
      const body = await send.json();
      assert.equal(body.success, false);
      assert.equal(body.code, 'SECONDARY_BOT_DISABLED');
      assert.ok(
        logs.some((line) => line.includes('sqlite unavailable')),
        'setting read error should be logged'
      );
      assert.equal(logs.some((line) => line.includes(BRIDGE_TOKEN)), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('trusts cf-connecting-ip only from loopback peers or with TRUST_PROXY=1 and keeps the 128-char cap', () => {
    const { getClientIp } = bridgeServerModule;
    // Default (no TRUST_PROXY): non-loopback peers cannot spoof the header.
    assert.equal(
      getClientIp({
        headers: { 'cf-connecting-ip': '198.51.100.7' },
        socket: { remoteAddress: '203.0.113.9' },
      }),
      '203.0.113.9'
    );
    assert.equal(
      getClientIp({
        headers: { 'cf-connecting-ip': '198.51.100.7' },
        socket: { remoteAddress: '10.0.0.5' },
      }),
      '10.0.0.5'
    );
    // Render/Cloudflare opt-in (TRUST_PROXY=1): the Cloudflare header is the
    // client even when the socket peer is a proxy address.
    assert.equal(
      getClientIp(
        {
          headers: { 'cf-connecting-ip': '198.51.100.7' },
          socket: { remoteAddress: '10.0.0.5' },
        },
        true
      ),
      '198.51.100.7'
    );
    // Loopback peers (local tunnel) may supply the header.
    for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      assert.equal(
        getClientIp({
          headers: { 'cf-connecting-ip': '198.51.100.7' },
          socket: { remoteAddress },
        }),
        '198.51.100.7',
        `loopback peer ${remoteAddress} should trust cf-connecting-ip`
      );
    }
    assert.equal(
      getClientIp({
        headers: { 'cf-connecting-ip': 'x'.repeat(300) },
        socket: { remoteAddress: '127.0.0.1' },
      }).length,
      128
    );
    assert.equal(
      getClientIp({
        headers: { 'cf-connecting-ip': '198.51.100.7' },
        socket: { remoteAddress: '' },
      }),
      'unknown'
    );
  });

  it('warms up the LINE connection on startup only when the bot is enabled', async () => {
    const { warmSecondaryBotOnStartup } = bridgeServerModule;
    assert.equal(typeof warmSecondaryBotOnStartup, 'function');
    const logger = { log() {}, warn() {}, error() {} };
    const calls = [];
    const bot = {
      async checkSecondaryBotStatus() {
        calls.push('status');
        return { online: true, status: 'online' };
      },
    };

    // Enabled: warm once.
    assert.equal(
      await warmSecondaryBotOnStartup(bot, BRIDGE_TOKEN, logger, {
        getSetting: async (key) => (key === 'secondary_bot_enabled' ? '1' : null),
      }),
      true
    );
    assert.equal(calls.length, 1);

    // Explicitly disabled: skip.
    calls.length = 0;
    assert.equal(
      await warmSecondaryBotOnStartup(bot, BRIDGE_TOKEN, logger, {
        getSetting: async () => '0',
      }),
      false
    );
    assert.equal(calls.length, 0);

    // Setting read failure (e.g. remote D1 unavailable): skip without throwing.
    await assert.doesNotReject(
      warmSecondaryBotOnStartup(bot, BRIDGE_TOKEN, logger, {
        getSetting: async () => {
          throw new Error('remote settings unavailable');
        },
      })
    );
    assert.equal(calls.length, 0);

    // A stub bot without checkSecondaryBotStatus is tolerated.
    assert.equal(
      await warmSecondaryBotOnStartup({}, BRIDGE_TOKEN, logger, {
        getSetting: async () => '1',
      }),
      false
    );
  });
});
