import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApp } from '../worker/src/index.ts';
import { createSession, renewSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { invalidateSettingsCache, setUserAdmin, upsertLineGroupMember, markLineGroupMemberLeft } from '../worker/src/db/repositories.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

const GROUP = 'Cclass-group';
const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse('2027-01-04T08:00:00+08:00');

describe('Staying signed in', () => {
  let env;
  let app;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: START });
    clearIsolateCache();
    invalidateSettingsCache();
    const db = new InMemoryD1Database();
    db.tables.settings.set('line_group_id', GROUP);
    env = { DB: db, SESSION_SECRET: randomUUID(), ADMIN_USER_IDS: 'Uadmin' };
    app = createApp();
  });
  afterEach(() => mock.timers.reset());

  /** Moves the clock and drops short-lived caches, as another day in production would. */
  const later = (days) => {
    mock.timers.setTime(Date.now() + days * DAY);
    clearIsolateCache();
    invalidateSettingsCache();
  };
  const signIn = async (userId, isAdmin = false) => {
    if (!isAdmin) await upsertLineGroupMember(env, GROUP, userId);
    return (await createSession(env, { userId, displayName: 'Student', isAdmin })).token;
  };
  /** Opens Morrow with a cookie, as a browser does; gives the status and the cookie it holds afterwards. */
  const open = async (token) => {
    const reply = await app.fetch(
      new Request('https://morrow.test/api/auth/session', { headers: { Cookie: `${cookieName}=${token}` } }),
      env
    );
    const header = reply.headers.get('Set-Cookie') ?? '';
    const [, value] = /=([^;]+);/.exec(header) ?? [];
    return {
      status: reply.status,
      token: value ? decodeURIComponent(value) : token,
      renewed: Boolean(value),
      days: Number(/Max-Age=(\d+)/.exec(header)?.[1] ?? 0) / (24 * 60 * 60),
    };
  };
  const cookieName = 'ckhs_admin_session';

  it('keeps a classmate signed in all year when Morrow is opened now and then', async () => {
    let token = await signIn('Ustudent');
    for (let i = 0; i < 14; i += 1) {
      later(25);
      const visit = await open(token);
      assert.equal(visit.status, 200, `visit ${i + 1}`);
      assert.equal(visit.days, 30);
      token = visit.token;
    }
  });

  it('signs a classmate out after 30 days away', async () => {
    const token = await signIn('Ustudent');
    later(31);
    assert.equal((await open(token)).status, 401);
  });

  it('renews at most once a day', async () => {
    const token = await signIn('Ustudent');
    assert.equal((await open(token)).renewed, false);
    later(1.5);
    const visit = await open(token);
    assert.equal(visit.renewed, true);
    assert.equal((await open(visit.token)).renewed, false);
  });

  it('leaves one session per browser, so signing out after a renewal leaves none', async () => {
    const token = await signIn('Ustudent');
    later(2);
    assert.equal((await open(token)).token, token);
    assert.equal(env.DB.tables.sessions.size, 1);
    await app.fetch(new Request('https://morrow.test/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: `${cookieName}=${token}`, Origin: 'https://morrow.test' },
    }), env);
    assert.equal(env.DB.tables.sessions.size, 0);
    assert.equal((await open(token)).status, 401);
  });

  it('ends at once when the person leaves the class group', async () => {
    let token = await signIn('Ustudent');
    later(2);
    token = (await open(token)).token;
    await markLineGroupMemberLeft(env, GROUP, 'Ustudent');
    clearIsolateCache();
    assert.equal((await open(token)).status, 401);
  });

  it('gives an administrator a week, and never extends a sign-in by admin key', async () => {
    let token = await signIn('Uadmin', true);
    later(5);
    const visit = await open(token);
    assert.equal(visit.days, 7);

    token = await signIn('admin_key1', true);
    later(5);
    assert.equal((await open(token)).renewed, false);
    later(3);
    assert.equal((await open(token)).status, 401);
  });

  it('shortens the session of a classmate who becomes an administrator', async () => {
    const token = await signIn('Ustudent');
    await setUserAdmin(env, 'Ustudent', true);
    clearIsolateCache();
    const visit = await open(token);
    assert.equal(visit.days, 7);
  });

  it('keeps the name an administrator gave someone', async () => {
    const token = await signIn('Ustudent');
    env.DB.tables.users.get('Ustudent').display_name = 'Renamed';
    later(2);
    assert.equal((await open(token)).renewed, true);
    assert.equal(env.DB.tables.users.get('Ustudent').display_name, 'Renamed');
  });

  it('does not bring back a session that was removed while it was being renewed', async () => {
    const token = await signIn('Ustudent');
    env.DB.tables.sessions.delete(token);
    const user = { userId: 'Ustudent', displayName: 'Student', isAdmin: false };
    assert.equal(await renewSession(env, token, { user, expiresAt: Date.now() + DAY }), null);
    assert.equal(env.DB.tables.sessions.size, 0);
  });

  it('ends every device of a new administrator within a week', async () => {
    const tablet = await signIn('Ustudent');
    await setUserAdmin(env, 'Ustudent', true);
    later(7);
    assert.equal((await open(tablet)).status, 401);
  });

  it('signs out for good, also while the whole class shares one address', async () => {
    const token = await signIn('Ustudent');
    const signOut = () => app.fetch(new Request('https://morrow.test/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: `${cookieName}=${token}`, Origin: 'https://morrow.test', 'CF-Connecting-IP': '203.0.113.9' },
    }), env);
    for (let i = 0; i < 40; i += 1) assert.equal((await signOut()).status, 200, `sign-out ${i + 1}`);
    assert.equal((await open(token)).status, 401);
  });

  it('looks a session up once when the page asks who is signed in', async () => {
    const token = await signIn('Ustudent');
    env.DB.resetCounters();
    await open(token);
    assert.equal(env.DB.readSql.filter((sql) => /FROM sessions/i.test(sql)).length, 1);
  });
});
