import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../worker/src/index.ts';
import { ADMIN_SESSION_COOKIE, createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    SITE_URL: 'https://morrow.test',
    SESSION_SECRET: 'gc-test-session-secret-32-chars-minimum!!',
    LINE_GROUP_ID: 'C_CLASS_GROUP',
    GOOGLE_OAUTH_CLIENT_ID: 'gc-client-id.apps.googleusercontent.com',
    GOOGLE_OAUTH_CLIENT_SECRET: 'gc-client-secret-value',
    ENVIRONMENT: 'test',
    TRUST_CLOUDFLARE: '1',
    ...overrides,
  };
}

async function makeAdminCookie(env, db, userId = 'U_GC_ADMIN') {
  db.sqlite
    .prepare('INSERT OR REPLACE INTO admin_users (user_id, user_name) VALUES (?, ?)')
    .run(userId, 'GC Admin');
  const { token } = await createSession(env, {
    userId,
    displayName: 'GC Admin',
    isAdmin: true,
    isEnvAdmin: true,
  });
  return { token, cookie: `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}` };
}

async function makeMemberCookie(env, db, userId = 'U_GC_MEMBER') {
  db.sqlite
    .prepare(
      "INSERT OR REPLACE INTO line_group_members (group_id, user_id, display_name, is_active) VALUES ('C_CLASS_GROUP', ?, ?, 1)"
    )
    .run(userId, 'GC Member');
  const { token } = await createSession(env, {
    userId,
    displayName: 'GC Member',
    isAdmin: false,
    isEnvAdmin: false,
  });
  return { token, cookie: `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}` };
}

describe('Google Classroom admin routes & OAuth security (OPS-01 + SEC-06)', () => {
  let db;
  let env;
  let app;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    db = createSqliteD1();
    env = makeEnv(db);
    app = createApp();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    clearIsolateCache();
  });

  it('rejects unauthenticated and non-admin callers across all admin endpoints', async () => {
    const member = await makeMemberCookie(env, db);
    const endpoints = [
      ['GET', '/api/admin/google-classroom/status'],
      ['GET', '/api/admin/google-classroom/connect'],
      ['POST', '/api/admin/google-classroom/disconnect'],
      ['PATCH', '/api/admin/google-classroom/settings'],
      ['PATCH', '/api/admin/google-classroom/courses/course-1'],
      ['POST', '/api/admin/google-classroom/sync'],
    ];

    for (const [method, path] of endpoints) {
      const unauth = await app.fetch(new Request(`https://morrow.test${path}`, { method }), env);
      assert.equal(unauth.status, 401, `${method} ${path} unauthenticated -> 401`);

      const nonAdmin = await app.fetch(
        new Request(`https://morrow.test${path}`, {
          method,
          headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
          body: method === 'GET' ? undefined : JSON.stringify({}),
        }),
        env
      );
      assert.equal(nonAdmin.status, 403, `${method} ${path} member -> 403`);
    }
  });

  it('returns 503 OAUTH_NOT_CONFIGURED on /connect when Google OAuth env vars are unset', async () => {
    const unconfiguredEnv = makeEnv(db, {
      GOOGLE_OAUTH_CLIENT_ID: '',
      GOOGLE_OAUTH_CLIENT_SECRET: '',
    });
    const admin = await makeAdminCookie(unconfiguredEnv, db);

    const res = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/connect', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      unconfiguredEnv
    );
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'OAUTH_NOT_CONFIGURED');
  });

  it('enforces OAuth callback error sanitization, session binding, and single-use nonce (SEC-06)', async () => {
    const admin1 = await makeAdminCookie(env, db, 'U_GC_ADMIN_1');
    const admin2 = await makeAdminCookie(env, db, 'U_GC_ADMIN_2');
    const member = await makeMemberCookie(env, db, 'U_GC_MEMBER_1');

    // 1. Upstream error query maps to static safe code (never echoes raw query string).
    const denied = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/callback?error=raw_secret_error'),
      env
    );
    assert.equal(denied.status, 302);
    assert.equal(denied.headers.get('location'), '/admin/?tab=classroom&gc_error=oauth_denied');

    // 2. Missing params or invalid state -> static invalid_state.
    const missing = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/callback?code=abc'),
      env
    );
    assert.equal(missing.status, 302);
    assert.equal(missing.headers.get('location'), '/admin/?tab=classroom&gc_error=invalid_state');

    const badState = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/callback?code=abc&state=forged.sig'),
      env
    );
    assert.equal(badState.status, 302);
    assert.equal(badState.headers.get('location'), '/admin/?tab=classroom&gc_error=invalid_state');

    // 3. Initiate OAuth flow as admin1.
    const connectRes = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/connect', {
        headers: { Authorization: `Bearer ${admin1.token}` },
      }),
      env
    );
    assert.equal(connectRes.status, 200);
    const { authUrl } = (await connectRes.json()).data;
    const state = new URL(authUrl).searchParams.get('state');
    assert.ok(state, 'expected signed state in authUrl');

    // 4. Callback without session, with non-admin session, or with a different admin session -> session_mismatch.
    for (const headers of [
      {},
      { Cookie: member.cookie },
      { Cookie: admin2.cookie },
    ]) {
      const mismatch = await app.fetch(
        new Request(
          `https://morrow.test/api/admin/google-classroom/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
          { headers }
        ),
        env
      );
      assert.equal(mismatch.status, 302);
      assert.equal(mismatch.headers.get('location'), '/admin/?tab=classroom&gc_error=session_mismatch');
    }

    // 5. Valid callback with matching admin1 session succeeds, stores encrypted tokens, logs audit, and consumes nonce.
    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({
            access_token: 'ya29.test-access-token',
            refresh_token: '1//test-refresh-token',
            expires_in: 3600,
            scope: 'https://www.googleapis.com/auth/classroom.courses.readonly',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (href.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(JSON.stringify({ email: 'teacher@school.edu.tw' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (href.startsWith('https://classroom.googleapis.com/v1/courses?')) {
        return new Response(
          JSON.stringify({
            courses: [{ id: 'course-101', name: '高二數學', section: '201', courseState: 'ACTIVE' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (href.includes('/courseWork') || href.includes('/announcements')) {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const okRes = await app.fetch(
      new Request(
        `https://morrow.test/api/admin/google-classroom/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: admin1.cookie } }
      ),
      env
    );
    assert.equal(okRes.status, 302);
    assert.equal(okRes.headers.get('location'), '/admin/?tab=classroom&gc_connected=1');

    // Stored refresh token in D1 is encrypted (not raw plaintext).
    const authRow = db.sqlite.prepare('SELECT account_email, encrypted_refresh_token FROM google_classroom_auth WHERE id = 1').get();
    assert.equal(authRow.account_email, 'teacher@school.edu.tw');
    assert.ok(String(authRow.encrypted_refresh_token).length > 0);
    assert.equal(String(authRow.encrypted_refresh_token).includes('1//test-refresh-token'), false);

    // 6. Replaying the exact same signed state fails because the single-use nonce was consumed.
    const replay = await app.fetch(
      new Request(
        `https://morrow.test/api/admin/google-classroom/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: admin1.cookie } }
      ),
      env
    );
    assert.equal(replay.status, 302);
    assert.equal(replay.headers.get('location'), '/admin/?tab=classroom&gc_error=invalid_state');

    // 7. Status, settings, course toggle, sync, and disconnect routes all work cleanly.
    const statusRes = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/status', {
        headers: { Authorization: `Bearer ${admin1.token}` },
      }),
      env
    );
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.data.connected, true);
    assert.equal(statusJson.data.email, 'teacher@school.edu.tw');
    assert.equal(statusJson.data.courses.length, 1);

    const patchSettings = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/settings', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${admin1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoSyncEnabled: true }),
      }),
      env
    );
    assert.equal(patchSettings.status, 200);
    assert.equal((await patchSettings.json()).data.autoSyncEnabled, true);

    const patchCourse = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/courses/course-101', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${admin1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      }),
      env
    );
    assert.equal(patchCourse.status, 200);

    const missingCourse = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/courses/does-not-exist', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${admin1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      }),
      env
    );
    assert.equal(missingCourse.status, 404);

    const syncRes = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/sync', {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin1.token}` },
      }),
      env
    );
    assert.equal(syncRes.status, 200);
    assert.equal((await syncRes.json()).success, true);

    const discRes = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/disconnect', {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin1.token}` },
      }),
      env
    );
    assert.equal(discRes.status, 200);

    const afterDisc = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/status', {
        headers: { Authorization: `Bearer ${admin1.token}` },
      }),
      env
    );
    assert.equal((await afterDisc.json()).data.connected, false);
  });
});
