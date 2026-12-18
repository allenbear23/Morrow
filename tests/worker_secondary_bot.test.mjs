import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { invalidateSettingsCache, upsertLineGroupMember } from '../worker/src/db/repositories.ts';
import { sendDailyReminder } from '../worker/src/services/reminder.ts';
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

async function setupBridgeConfigured(db, env, app) {
  db.tables.settings.set('secondary_bot_enabled', '1');
  db.tables.settings.set('secondary_bot_target', 'C_SEC_GROUP');
  db.tables.settings.set('secondary_bot_url', BRIDGE_URL);
  db.tables.settings.set('line_group_id', 'C_MAIN_GROUP');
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
  });

  it('returns 200 disconnected when bridge is unreachable or rejects the token, without leaking the token', async () => {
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
    assert.equal(unreachable.data.status, 'disconnected');
    assert.equal(unreachable.data.connected, false);
    assert.ok(unreachable.data.lastError);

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

  it('PATCH settings validates bridge URL and persists values; settings exposes env token flag', async () => {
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
      new Request('https://morrow.test/api/secondary-bot/login-qr'),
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

    const qrRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/login-qr?force=1', {
        headers: authHeaders(admin.token),
      }),
      env
    );
    assert.equal(qrRes.status, 200);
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

    const qrCall = calls.find((c) => c.pathname === '/login-qr');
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

describe('server/bridge-server.js', () => {
  it('passes node --check syntax validation', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const target = path.join(here, '..', 'server', 'bridge-server.js');
    execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' });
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
});
