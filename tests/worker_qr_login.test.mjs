import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { invalidateSettingsCache, setSetting, upsertLineGroupMember } from '../worker/src/db/repositories.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

function makeEnv(db) {
  return {
    DB: db,
    ['SESSION_' + 'SECRET']: 'unit-test-qr-login-secret-0123456789',
    ['ADMIN_' + 'KEY']: 'unit-test-admin-fixture',
    ADMIN_USER_IDS: 'U_ADMIN_MOBILE',
  };
}

describe('computer QR code login flow', () => {
  let db;
  let env;
  let app;
  let adminToken;
  let studentToken;

  beforeEach(async () => {
    clearIsolateCache();
    invalidateSettingsCache();
    db = createSqliteD1();
    env = makeEnv(db);
    app = createApp();

    await setSetting(env, 'line_group_id', 'C_QR_TEST_GROUP');
    await upsertLineGroupMember(env, 'C_QR_TEST_GROUP', 'U_STUDENT_1', '一般同學', '');

    const adminSession = await createSession(env, {
      userId: 'U_ADMIN_MOBILE',
      displayName: '班長管理員',
      isAdmin: true,
    });
    adminToken = adminSession.token;

    const studentSession = await createSession(env, {
      userId: 'U_STUDENT_1',
      displayName: '一般同學',
      isAdmin: false,
    });
    studentToken = studentSession.token;
  });

  it('rejects wrong claimSecret and blocks non-admin approval', async () => {
    const initRes = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ target: 'admin' }),
      }),
      env
    );
    assert.equal(initRes.status, 201);
    const initJson = await initRes.json();
    const { challengeId, claimSecret } = initJson.data;
    assert.match(challengeId, /^[a-f0-9]{32}$/);
    assert.ok(claimSecret.length >= 48);

    // Wrong claimSecret must be rejected with 403
    const badPoll = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ challengeId, claimSecret: '0'.repeat(48) }),
      }),
      env
    );
    assert.equal(badPoll.status, 403);
    assert.equal((await badPoll.json()).code, 'INVALID_CLAIM_SECRET');

    // Non-admin cannot inspect or approve
    const studentInspect = await app.fetch(
      new Request(`https://morrow.test/api/auth/qr-login/${challengeId}`, {
        headers: { Authorization: `Bearer ${studentToken}` },
      }),
      env
    );
    assert.equal(studentInspect.status, 403);

    const studentApprove = await app.fetch(
      new Request(`https://morrow.test/api/auth/qr-login/${challengeId}/approve`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${studentToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ grantMode: 'admin' }),
      }),
      env
    );
    assert.equal(studentApprove.status, 403);
  });

  it('approves admin login on mobile, sets HttpOnly session cookie on computer, and prevents replay', async () => {
    const initRes = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ target: 'admin' }),
      }),
      env
    );
    const { challengeId, claimSecret } = (await initRes.json()).data;

    // Poll before approval -> pending
    const pendingRes = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ challengeId, claimSecret }),
      }),
      env
    );
    assert.equal((await pendingRes.json()).status, 'pending');

    // Mobile admin approves
    const approveRes = await app.fetch(
      new Request(`https://morrow.test/api/auth/qr-login/${challengeId}/approve`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ grantMode: 'admin' }),
      }),
      env
    );
    assert.equal(approveRes.status, 200);

    // Computer polls -> gets HttpOnly session cookie + admin user
    const claimRes = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ challengeId, claimSecret }),
      }),
      env
    );
    assert.equal(claimRes.status, 200);
    const setCookie = claimRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /HttpOnly/i);
    const claimJson = await claimRes.json();
    assert.equal(claimJson.status, 'approved');
    assert.equal(claimJson.grantMode, 'admin');
    assert.equal(claimJson.user.userId, 'U_ADMIN_MOBILE');
    assert.equal(claimJson.user.isAdmin, true);

    // Replay poll must return expired (one-time use)
    const replayRes = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ challengeId, claimSecret }),
      }),
      env
    );
    assert.equal((await replayRes.json()).status, 'expired');

    // The issued cookie authenticates /api/auth/session
    const cookiePair = setCookie.split(';')[0];
    const sessionRes = await app.fetch(
      new Request('https://morrow.test/api/auth/session', {
        headers: { Cookie: cookiePair },
      }),
      env
    );
    assert.equal(sessionRes.status, 200);
    const sessionJson = await sessionRes.json();
    assert.equal(sessionJson.user.isAdmin, true);
  });

  it('approves classroom desk unlock with time-limited desk cookie and supports rejection', async () => {
    // 1) Desk unlock approval
    const initRes = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ target: 'desk' }),
      }),
      env
    );
    const { challengeId, claimSecret } = (await initRes.json()).data;

    const approveRes = await app.fetch(
      new Request(`https://morrow.test/api/auth/qr-login/${challengeId}/approve`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ grantMode: 'desk', ttlMinutes: 60 }),
      }),
      env
    );
    assert.equal(approveRes.status, 200);

    const claimRes = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ challengeId, claimSecret }),
      }),
      env
    );
    assert.equal(claimRes.status, 200);
    const setCookie = claimRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /morrow_classroom_desk=/);
    const claimJson = await claimRes.json();
    assert.equal(claimJson.status, 'approved');
    assert.equal(claimJson.grantMode, 'desk');

    // Desk cookie unlocks /api/classroom-desk/overview
    const deskCookie = setCookie.split(';')[0];
    const overviewRes = await app.fetch(
      new Request('https://morrow.test/api/classroom-desk/overview', {
        headers: { Cookie: deskCookie },
      }),
      env
    );
    assert.equal(overviewRes.status, 200);

    // 2) Rejection flow
    const initRes2 = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ target: 'admin' }),
      }),
      env
    );
    const c2 = (await initRes2.json()).data;
    const rejRes = await app.fetch(
      new Request(`https://morrow.test/api/auth/qr-login/${c2.challengeId}/reject`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(rejRes.status, 200);

    const pollRej = await app.fetch(
      new Request('https://morrow.test/api/auth/qr-login/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ challengeId: c2.challengeId, claimSecret: c2.claimSecret }),
      }),
      env
    );
    assert.equal((await pollRej.json()).status, 'rejected');
  });
});
