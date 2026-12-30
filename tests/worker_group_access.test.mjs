import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import {
  invalidateSettingsCache,
  isActiveGroupMember,
  markLineGroupMemberLeft,
  upsertLineGroupMember,
} from '../worker/src/db/repositories.ts';
import { checkGroupMembership } from '../worker/src/services/line.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

const CLASS_GROUP = 'C_CLASS_GROUP';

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

function lineSignature(body, secret) {
  return crypto.createHmac('sha256', secret).update(body).digest('base64');
}

function sessionsFor(db, userId) {
  return Array.from(db.tables.sessions.values()).filter((s) => s.user_id === userId);
}

function addDbAdmin(db, userId) {
  db.tables.admin_users.set(userId, {
    user_id: userId,
    user_name: '',
    created_at: new Date().toISOString(),
  });
}

describe('LINE class-group access control', () => {
  let db;
  let env;
  let app;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    invalidateSettingsCache();
    db = new InMemoryD1Database();
    env = makeEnv(db);
    app = createApp();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  function enableClassGroup(groupId = CLASS_GROUP) {
    db.tables.settings.set('line_group_id', groupId);
    invalidateSettingsCache();
  }

  function mockLine({ userId, groupStatus = 200, profileStatus = 200 } = {}) {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      calls.push({
        href,
        method: init?.method,
        auth: init?.headers?.Authorization,
      });
      if (href.startsWith('https://api.line.me/oauth2/v2.1/verify?')) {
        return jsonResponse({ client_id: '2011709555', expires_in: 3600 });
      }
      if (href === 'https://api.line.me/v2/profile') {
        if (profileStatus !== 200) {
          return jsonResponse({ message: 'profile failed' }, profileStatus);
        }
        return jsonResponse({
          userId,
          displayName: `Name ${userId}`,
          pictureUrl: `https://example.test/${userId}.jpg`,
        });
      }
      if (href.includes(`/v2/bot/group/${CLASS_GROUP}/member/${userId}`)) {
        return jsonResponse(
          groupStatus === 200 ? { userId, displayName: `Name ${userId}` } : { message: 'Not found' },
          groupStatus
        );
      }
      return jsonResponse({});
    };
    return calls;
  }

  async function login(accessToken) {
    return app.fetch(
      new Request('https://morrow.test/api/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken }),
      }),
      env
    );
  }

  it('classifies group member profile responses without trusting transient errors', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ href: String(url), auth: init?.headers?.Authorization });
      return jsonResponse({});
    };
    assert.equal(await checkGroupMembership('tok', CLASS_GROUP, 'U_MEMBER'), 'member');
    assert.match(calls[0].href, /\/v2\/bot\/group\/C_CLASS_GROUP\/member\/U_MEMBER$/);
    assert.equal(calls[0].auth, 'Bearer tok');

    globalThis.fetch = async () => jsonResponse({}, 404);
    assert.equal(await checkGroupMembership('tok', CLASS_GROUP, 'U_MEMBER'), 'not_member');

    globalThis.fetch = async () => jsonResponse({}, 500);
    assert.equal(await checkGroupMembership('tok', CLASS_GROUP, 'U_MEMBER'), 'unavailable');

    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    assert.equal(await checkGroupMembership('tok', CLASS_GROUP, 'U_MEMBER'), 'unavailable');
    assert.equal(await checkGroupMembership('', CLASS_GROUP, 'U_MEMBER'), 'unavailable');
  });

  it('admits only verified group members and records them for later requests', async () => {
    enableClassGroup();
    mockLine({ userId: 'U_MEMBER_1', groupStatus: 200 });

    const okRes = await login('access-member');
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.user.userId, 'U_MEMBER_1');
    assert.equal(await isActiveGroupMember(env, CLASS_GROUP, 'U_MEMBER_1'), true);
    assert.equal(sessionsFor(db, 'U_MEMBER_1').length, 1);
    assert.equal(db.tables.users.has('U_MEMBER_1'), true);
  });

  it('rejects a valid LINE account that is not in the class group without creating a session', async () => {
    enableClassGroup();
    mockLine({ userId: 'U_OUTSIDER', groupStatus: 404 });

    const res = await login('access-outsider');
    assert.equal(res.status, 403);
    assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.code, 'GROUP_MEMBERSHIP_REQUIRED');
    assert.equal(await isActiveGroupMember(env, CLASS_GROUP, 'U_OUTSIDER'), false);
    assert.equal(sessionsFor(db, 'U_OUTSIDER').length, 0);
    assert.equal(db.tables.users.has('U_OUTSIDER'), false);
  });

  it('fails closed when membership cannot be checked, then admits a webhook-observed member', async () => {
    enableClassGroup();
    mockLine({ userId: 'U_UNVERIFIED', groupStatus: 500 });

    const denied = await login('access-unverified');
    assert.equal(denied.status, 503);
    const deniedJson = await denied.json();
    assert.equal(deniedJson.code, 'GROUP_MEMBERSHIP_UNVERIFIED');
    assert.equal(sessionsFor(db, 'U_UNVERIFIED').length, 0);

    await upsertLineGroupMember(env, CLASS_GROUP, 'U_UNVERIFIED', {
      displayName: 'Observed Member',
    });

    const okRes = await login('access-unverified');
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.user.userId, 'U_UNVERIFIED');
    assert.equal(sessionsFor(db, 'U_UNVERIFIED').length, 1);
  });

  it('denies a webhook-observed member when the LINE API reports they are not in the group', async () => {
    enableClassGroup();
    await upsertLineGroupMember(env, CLASS_GROUP, 'U_KNOWN', { displayName: 'Known' });
    const existing = await createSession(env, {
      userId: 'U_KNOWN',
      displayName: 'Known',
      isAdmin: false,
    });
    const calls = mockLine({ userId: 'U_KNOWN', groupStatus: 404 });

    const res = await login('access-known');
    assert.equal(res.status, 403);
    const json = await res.json();
    assert.equal(json.code, 'GROUP_MEMBERSHIP_REQUIRED');
    assert.equal(calls.some((c) => c.href.includes('/member/U_KNOWN')), true);
    assert.equal(await isActiveGroupMember(env, CLASS_GROUP, 'U_KNOWN'), false);
    assert.equal(db.tables.sessions.has(existing.token), false);
  });

  it('exempts env-managed admins from group membership, rejects DB admins outside the group, and denies everyone when no group is configured', async () => {
    enableClassGroup();
    const envAdminEnv = makeEnv(db, { ADMIN_USER_IDS: 'U_ENV_ADMIN_LINE' });
    mockLine({ userId: 'U_ENV_ADMIN_LINE', groupStatus: 404 });

    const envAdminRes = await app.fetch(
      new Request('https://morrow.test/api/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken: 'access-env-admin' }),
      }),
      envAdminEnv
    );
    assert.equal(envAdminRes.status, 200);
    const envAdminJson = await envAdminRes.json();
    assert.equal(envAdminJson.user.isAdmin, true);
    assert.equal(await isActiveGroupMember(env, CLASS_GROUP, 'U_ENV_ADMIN_LINE'), false);

    // A DB-only admin who is not in the class group must not bypass group access.
    db.tables.admin_users.set('U_ADMIN_LINE', {
      user_id: 'U_ADMIN_LINE',
      user_name: '',
      created_at: new Date().toISOString(),
    });
    mockLine({ userId: 'U_ADMIN_LINE', groupStatus: 404 });

    const dbAdminRes = await login('access-admin');
    assert.equal(dbAdminRes.status, 403);
    const dbAdminJson = await dbAdminRes.json();
    assert.equal(dbAdminJson.code, 'GROUP_MEMBERSHIP_REQUIRED');
    assert.equal(db.tables.admin_users.has('U_ADMIN_LINE'), false);

    db.tables.settings.set('line_group_id', '');
    invalidateSettingsCache();
    mockLine({ userId: 'U_NO_GROUP', groupStatus: 200 });
    const noGroupRes = await login('access-no-group');
    assert.equal(noGroupRes.status, 503);
    const noGroupJson = await noGroupRes.json();
    assert.equal(noGroupJson.code, 'GROUP_NOT_CONFIGURED');
    assert.equal(sessionsFor(db, 'U_NO_GROUP').length, 0);
  });

  it('invalidates existing student sessions when group membership is missing or revoked, while admins stay valid', async () => {
    enableClassGroup();
    const student = await createSession(env, {
      userId: 'U_SESSION_1',
      displayName: 'Student',
      isAdmin: false,
    });
    addDbAdmin(db, 'U_SESSION_ADMIN');
    const admin = await createSession(env, {
      userId: 'U_SESSION_ADMIN',
      displayName: 'Admin',
      isAdmin: true,
    });

    const fetchTodos = (token) =>
      app.fetch(
        new Request('https://morrow.test/api/todos', {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env
      );

    const missing = await fetchTodos(student.token);
    assert.equal(missing.status, 401);
    assert.match(missing.headers.get('cache-control') ?? '', /no-store/);

    await upsertLineGroupMember(env, CLASS_GROUP, 'U_SESSION_1');
    assert.equal((await fetchTodos(student.token)).status, 200);

    await markLineGroupMemberLeft(env, CLASS_GROUP, 'U_SESSION_1');
    assert.equal((await fetchTodos(student.token)).status, 401);
    const refresh = await app.fetch(
      new Request('https://morrow.test/api/auth/session', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(refresh.status, 401);

    // A configured member is admitted again, but clearing the class group
    // setting fails closed for every non-admin session.
    await upsertLineGroupMember(env, CLASS_GROUP, 'U_SESSION_1');
    assert.equal((await fetchTodos(student.token)).status, 200);
    db.tables.settings.set('line_group_id', '');
    invalidateSettingsCache();
    assert.equal((await fetchTodos(student.token)).status, 401);

    assert.equal((await fetchTodos(admin.token)).status, 200);
  });

  it('records joined/messaging members and revokes student sessions on memberLeft webhooks', async () => {
    enableClassGroup();
    globalThis.fetch = async () => jsonResponse({});

    async function webhook(events) {
      const body = JSON.stringify({ events });
      return app.fetch(
        new Request('https://morrow.test/api/webhook', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-line-signature': lineSignature(body, env.LINE_CHANNEL_SECRET),
          },
          body,
        }),
        env
      );
    }

    const joinedRes = await webhook([
      {
        type: 'memberJoined',
        source: { type: 'group', groupId: CLASS_GROUP },
        joined: { members: [{ type: 'user', userId: 'U_JOINED_1' }] },
      },
      {
        type: 'memberJoined',
        source: { type: 'group', groupId: 'C_OTHER_GROUP' },
        joined: { members: [{ type: 'user', userId: 'U_OTHER_1' }] },
      },
    ]);
    assert.equal(joinedRes.status, 200);
    assert.equal(await isActiveGroupMember(env, CLASS_GROUP, 'U_JOINED_1'), true);
    assert.equal(
      Array.from(db.tables.line_group_members.values()).some(
        (m) => m.user_id === 'U_OTHER_1'
      ),
      false
    );

    const messageRes = await webhook([
      {
        type: 'message',
        replyToken: 'group-access-message-1',
        source: { type: 'group', groupId: CLASS_GROUP, userId: 'U_MESSAGE_1' },
        message: { type: 'text', text: '哈囉' },
      },
    ]);
    assert.equal(messageRes.status, 200);
    assert.equal(await isActiveGroupMember(env, CLASS_GROUP, 'U_MESSAGE_1'), true);

    const student = await createSession(env, {
      userId: 'U_JOINED_1',
      displayName: 'Joined Student',
      isAdmin: false,
    });
    // A DB admin's session is revoked on memberLeft, while env-managed admins
    // (ADMIN_USER_IDS) keep their sessions.
    addDbAdmin(db, 'U_JOINED_ADMIN');
    await upsertLineGroupMember(env, CLASS_GROUP, 'U_JOINED_ADMIN');
    const dbAdmin = await createSession(env, {
      userId: 'U_JOINED_ADMIN',
      displayName: 'Joined DB Admin',
      isAdmin: true,
    });
    const envAdminEnv = makeEnv(db, { ADMIN_USER_IDS: 'U_JOINED_ENV_ADMIN' });
    await upsertLineGroupMember(env, CLASS_GROUP, 'U_JOINED_ENV_ADMIN');
    const envAdmin = await createSession(envAdminEnv, {
      userId: 'U_JOINED_ENV_ADMIN',
      displayName: 'Joined Env Admin',
      isAdmin: true,
    });

    const leftBody = JSON.stringify({
      events: [
        {
          type: 'memberLeft',
          source: { type: 'group', groupId: CLASS_GROUP },
          left: {
            members: [
              { type: 'user', userId: 'U_JOINED_1' },
              { type: 'user', userId: 'U_JOINED_ADMIN' },
              { type: 'user', userId: 'U_JOINED_ENV_ADMIN' },
            ],
          },
        },
      ],
    });
    const leftRes = await app.fetch(
      new Request('https://morrow.test/api/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-line-signature': lineSignature(leftBody, envAdminEnv.LINE_CHANNEL_SECRET),
        },
        body: leftBody,
      }),
      envAdminEnv
    );
    assert.equal(leftRes.status, 200);
    assert.equal(await isActiveGroupMember(env, CLASS_GROUP, 'U_JOINED_1'), false);
    assert.equal(db.tables.sessions.has(student.token), false);
    assert.equal(db.tables.sessions.has(dbAdmin.token), false);
    assert.equal(db.tables.sessions.has(envAdmin.token), true);

    const denied = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(denied.status, 401);
    const dbAdminDenied = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        headers: { Authorization: `Bearer ${dbAdmin.token}` },
      }),
      env
    );
    assert.equal(dbAdminDenied.status, 401);
    const envAdminAllowed = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        headers: { Authorization: `Bearer ${envAdmin.token}` },
      }),
      envAdminEnv
    );
    assert.equal(envAdminAllowed.status, 200);
  });
});
