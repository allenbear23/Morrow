import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { invalidateSettingsCache } from '../worker/src/db/repositories.ts';
import {
  SecondaryBotSendResponseSchema,
  SecondaryBotTriggerResponseSchema,
} from '../shared/contracts.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

const BRIDGE_TOKEN = 'unit-test-bridge-token-fixture-0123456789';
const BRIDGE_URL = 'https://bridge.example.test';
const OFFICIAL_GROUP_ID = 'C1e1bd43bea89a2157a868c8e2c94e592';
const BRIDGE_GROUP_MID = 'c0123456789abcdef0123456789abcdef';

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

function weatherResponse() {
  return jsonResponse({
    daily: {
      time: ['2026-09-23'],
      weather_code: [1],
      temperature_2m_max: [28],
      temperature_2m_min: [22],
      precipitation_probability_max: [10],
    },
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

async function setupTargetMapping(db, env, options = {}) {
  const officialGroupId =
    options.officialGroupId === undefined ? OFFICIAL_GROUP_ID : options.officialGroupId;
  const secondaryTarget = options.secondaryTarget ?? '';
  const groups = options.groups ?? [[OFFICIAL_GROUP_ID, 'Test1']];

  db.tables.settings.set('secondary_bot_enabled', '1');
  db.tables.settings.set('secondary_bot_target', secondaryTarget);
  db.tables.settings.set('secondary_bot_url', BRIDGE_URL);
  db.tables.settings.set('line_group_id', officialGroupId);
  const nowIso = new Date().toISOString();
  for (const [groupId, groupName] of groups) {
    db.tables.line_groups.set(groupId, {
      group_id: groupId,
      group_name: groupName,
      picture_url: null,
      created_at: nowIso,
      updated_at: nowIso,
    });
  }
  invalidateSettingsCache();

  addDbAdmin(db, 'U_ADMIN_TARGET_MAP');
  return createSession(env, {
    userId: 'U_ADMIN_TARGET_MAP',
    displayName: 'Admin',
    isAdmin: true,
  });
}

function installBridgeFetchMock(defaults = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    const pathname = new URL(href).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ href, pathname, method: init?.method, body });

    if (pathname === '/trigger') {
      const target = body?.target ?? defaults.target ?? 'Test1';
      return jsonResponse({
        success: true,
        data: {
          success: true,
          skipped: false,
          target,
          messageId: 'm1',
          chatName: target,
          unsendAfterMs: 2500,
          result: { messageId: 'm1', chatName: target },
        },
      });
    }
    if (pathname === '/send') {
      const target = body?.target ?? defaults.target ?? 'Test1';
      return jsonResponse({
        success: true,
        data: {
          success: true,
          messageId: 'msg_send_1',
          chatId: target,
          chatName: target,
          message: body?.message ?? null,
          deviceProfile: 'chrome',
        },
      });
    }
    return jsonResponse({ success: false, error: 'not found' }, 404);
  };
  return calls;
}

function installBridgeFailureFetchMock(options = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    const pathname = new URL(href).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ href, pathname, method: init?.method, body });

    if (pathname === '/trigger') {
      return jsonResponse(
        { success: false, error: options.error ?? 'bridge down' },
        options.status ?? 500
      );
    }
    if (href.includes('api.line.me')) return jsonResponse({});
    return weatherResponse();
  };
  return calls;
}

describe('secondary bot admin routes resolve D1 group names for bridge targets', () => {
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

  it('maps the official line_group_id to its saved group name when triggering with the default target', async () => {
    const admin = await setupTargetMapping(db, env);
    const calls = installBridgeFetchMock();

    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/trigger', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = SecondaryBotTriggerResponseSchema.parse(await res.json());
    assert.equal(json.data.target, 'Test1');
    assert.equal(json.data.messageId, 'm1');
    assert.equal(json.data.chatName, 'Test1');
    assert.equal(json.data.unsendAfterMs, 2500);

    const triggerCall = calls.find((call) => call.pathname === '/trigger');
    assert.ok(triggerCall);
    assert.equal(triggerCall.href, `${BRIDGE_URL}/trigger`);
    assert.equal(triggerCall.method, 'POST');
    assert.deepEqual(triggerCall.body, { target: 'Test1', force: true });

    const audit = db.tables.audit_logs.find((row) => row.action === 'secondary_bot_trigger');
    assert.ok(audit);
    assert.equal(audit.actor_user_id, 'U_ADMIN_TARGET_MAP');
    assert.equal(audit.target, json.data.target);
    assert.deepEqual(JSON.parse(audit.detail), { skipped: false });
  });

  it('maps the official line_group_id to its saved group name when sending with the default target', async () => {
    const admin = await setupTargetMapping(db, env);
    const calls = installBridgeFetchMock();

    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ message: '測試' }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = SecondaryBotSendResponseSchema.parse(await res.json());
    assert.equal(json.data.messageId, 'msg_send_1');
    assert.equal(json.data.chatId, 'Test1');
    assert.equal(json.data.chatName, 'Test1');
    assert.equal(json.data.message, '測試');

    const sendCall = calls.find((call) => call.pathname === '/send');
    assert.ok(sendCall);
    assert.equal(sendCall.href, `${BRIDGE_URL}/send`);
    assert.equal(sendCall.method, 'POST');
    assert.deepEqual(sendCall.body, { target: 'Test1', message: '測試' });

    const audit = db.tables.audit_logs.find((row) => row.action === 'secondary_bot_send');
    assert.ok(audit);
    assert.equal(audit.actor_user_id, 'U_ADMIN_TARGET_MAP');
    assert.equal(audit.target, 'Test1');
    assert.deepEqual(JSON.parse(audit.detail), { messageLength: 2, unsendAfterMs: 0 });
  });

  it('keeps a configured bridge mid target unchanged even when the official group id maps to a name', async () => {
    const admin = await setupTargetMapping(db, env, {
      secondaryTarget: BRIDGE_GROUP_MID,
    });
    const calls = installBridgeFetchMock();

    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/trigger', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = SecondaryBotTriggerResponseSchema.parse(await res.json());
    assert.equal(json.data.target, BRIDGE_GROUP_MID);

    const triggerCall = calls.find((call) => call.pathname === '/trigger');
    assert.ok(triggerCall);
    assert.equal(triggerCall.body.target, BRIDGE_GROUP_MID);
    assert.notEqual(triggerCall.body.target, 'Test1');
    assert.equal(triggerCall.body.force, true);
  });

  it('passes explicit plain-name targets through unchanged', async () => {
    const admin = await setupTargetMapping(db, env);
    const calls = installBridgeFetchMock();

    const explicitRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/trigger', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ target: 'Test1' }),
      }),
      env
    );
    assert.equal(explicitRes.status, 200);
    assert.equal(
      calls.find((call) => call.pathname === '/trigger').body.target,
      'Test1'
    );

    calls.length = 0;
    const plainName = '班級群組';
    const plainRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ target: plainName, message: '測試' }),
      }),
      env
    );
    assert.equal(plainRes.status, 200);
    const plainCall = calls.find((call) => call.pathname === '/send');
    assert.ok(plainCall);
    assert.equal(plainCall.body.target, plainName);
    assert.equal(plainCall.body.message, '測試');
  });

  it('still returns SECONDARY_BOT_NO_TARGET when neither the request nor settings provide a target', async () => {
    const admin = await setupTargetMapping(db, env, {
      officialGroupId: '',
      groups: [],
    });
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('should not be called');
    };

    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ message: '測試' }),
      }),
      env
    );
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.code, 'SECONDARY_BOT_NO_TARGET');
    assert.equal(fetchCalls, 0);
  });

  it('saves a bridge-only push target beside the class group and sends through the secondary bridge', async () => {
    const admin = await setupTargetMapping(db, env);

    const settingsRes = await app.fetch(
      new Request('https://morrow.test/api/settings', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          line_group_id: OFFICIAL_GROUP_ID,
          secondary_bot_target: BRIDGE_GROUP_MID,
        }),
      }),
      env
    );
    assert.equal(settingsRes.status, 200);
    const settingsJson = await settingsRes.json();
    assert.equal(settingsJson.success, true);
    assert.equal(db.tables.settings.get('line_group_id'), OFFICIAL_GROUP_ID);
    assert.equal(db.tables.settings.get('secondary_bot_target'), BRIDGE_GROUP_MID);
    invalidateSettingsCache();

    const calls = installBridgeFetchMock();
    const res = await app.fetch(
      new Request('https://morrow.test/api/reminder/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ targetGroupId: BRIDGE_GROUP_MID }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.targetGroupId, BRIDGE_GROUP_MID);
    assert.match(json.message, /副帳號/);

    const triggerCalls = calls.filter((call) => call.pathname === '/trigger');
    assert.equal(triggerCalls.length, 1);
    assert.equal(triggerCalls[0].href, `${BRIDGE_URL}/trigger`);
    assert.equal(triggerCalls[0].method, 'POST');
    assert.deepEqual(triggerCalls[0].body, { target: BRIDGE_GROUP_MID, force: true });
    assert.equal(calls.filter((call) => call.href.includes('api.line.me')).length, 0);

    const audits = db.tables.audit_logs.filter((row) => row.action === 'reminder_send');
    assert.ok(audits.length > 0);
    const audit = audits.at(-1);
    assert.equal(audit.actor_user_id, 'U_ADMIN_TARGET_MAP');
    assert.deepEqual(JSON.parse(audit.detail), {
      targetGroupId: BRIDGE_GROUP_MID,
      via: 'secondary',
    });
  });

  it('returns SECONDARY_ONLY_TARGET instead of sending an explicit bridge mid to the official LINE API when the bridge fails', async () => {
    const admin = await setupTargetMapping(db, env, {
      secondaryTarget: BRIDGE_GROUP_MID,
    });
    const calls = installBridgeFailureFetchMock({ status: 500 });

    const res = await app.fetch(
      new Request('https://morrow.test/api/reminder/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ targetGroupId: BRIDGE_GROUP_MID }),
      }),
      env
    );
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.code, 'SECONDARY_ONLY_TARGET');
    assert.match(json.error, /副帳號/);

    const triggerCalls = calls.filter((call) => call.pathname === '/trigger');
    assert.equal(triggerCalls.length, 1);
    assert.deepEqual(triggerCalls[0].body, { target: BRIDGE_GROUP_MID, force: true });
    assert.equal(calls.filter((call) => call.href.includes('api.line.me')).length, 0);
    assert.equal(
      db.tables.audit_logs.filter((row) => row.action === 'reminder_send').length,
      0
    );
    assert.equal(db.tables.settings.get('line_group_id'), OFFICIAL_GROUP_ID);
    assert.equal(db.tables.settings.has('last_daily_schedule_date'), false);
  });

  it('returns SECONDARY_ONLY_TARGET without calling the bridge or official API when the secondary bot is disabled', async () => {
    const admin = await setupTargetMapping(db, env, {
      secondaryTarget: BRIDGE_GROUP_MID,
    });
    db.tables.settings.set('secondary_bot_enabled', '0');
    invalidateSettingsCache();
    const calls = installBridgeFailureFetchMock();

    const res = await app.fetch(
      new Request('https://morrow.test/api/reminder/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ targetGroupId: BRIDGE_GROUP_MID }),
      }),
      env
    );
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.code, 'SECONDARY_ONLY_TARGET');
    assert.match(json.error, /副帳號/);

    assert.equal(calls.filter((call) => call.pathname === '/trigger').length, 0);
    assert.equal(calls.filter((call) => call.href.includes('api.line.me')).length, 0);
    assert.equal(calls.length, 0);
    assert.equal(
      db.tables.audit_logs.filter((row) => row.action === 'reminder_send').length,
      0
    );
    assert.equal(db.tables.settings.get('line_group_id'), OFFICIAL_GROUP_ID);
    assert.equal(db.tables.settings.has('last_daily_schedule_date'), false);
  });

  it('still falls back to the official push for an explicit official group id when the bridge fails', async () => {
    const admin = await setupTargetMapping(db, env);
    const calls = installBridgeFailureFetchMock({ status: 500 });

    const res = await app.fetch(
      new Request('https://morrow.test/api/reminder/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ date: '2026-09-23', targetGroupId: OFFICIAL_GROUP_ID }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.targetGroupId, OFFICIAL_GROUP_ID);

    const triggerCalls = calls.filter((call) => call.pathname === '/trigger');
    assert.equal(triggerCalls.length, 1);
    assert.deepEqual(triggerCalls[0].body, { target: 'Test1', force: true });
    const pushCalls = calls.filter((call) =>
      call.href.includes('api.line.me/v2/bot/message/push')
    );
    assert.equal(pushCalls.length, 1);
    assert.equal(pushCalls[0].body.to, OFFICIAL_GROUP_ID);
    assert.equal(db.tables.settings.get('line_group_id'), OFFICIAL_GROUP_ID);

    const audit = db.tables.audit_logs
      .filter((row) => row.action === 'reminder_send')
      .at(-1);
    assert.ok(audit);
    assert.deepEqual(JSON.parse(audit.detail), {
      targetGroupId: OFFICIAL_GROUP_ID,
      via: 'official',
    });
  });

  it('refuses to send a stored bridge mid gate to the official LINE API on fallback', async () => {
    const admin = await setupTargetMapping(db, env, {
      officialGroupId: BRIDGE_GROUP_MID,
      groups: [],
    });
    db.tables.settings.set('secondary_bot_enabled', '0');
    invalidateSettingsCache();
    const calls = installBridgeFailureFetchMock();

    const res = await app.fetch(
      new Request('https://morrow.test/api/reminder/send', {
        method: 'POST',
        headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      }),
      env
    );
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.code, 'SECONDARY_ONLY_TARGET');
    assert.equal(calls.filter((call) => call.href.includes('api.line.me')).length, 0);
    assert.equal(calls.length, 0);
    assert.equal(db.tables.settings.get('line_group_id'), BRIDGE_GROUP_MID);
  });
});
