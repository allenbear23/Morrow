import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../worker/src/index.ts';
import { createTestSite } from '../worker/src/testSite.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

const LOCAL = 'http://localhost:8788';
const DEPLOYED = 'https://morrow-test.example.workers.dev';
const LOGIN_KEY = 'k'.repeat(24);

describe('test site sign-in', () => {
  let db;
  let site;
  let local;
  let deployed;

  beforeEach(() => {
    clearIsolateCache();
    db = createSqliteD1();
    site = createTestSite();
    local = { DB: db, ENVIRONMENT: 'local', LINE_GROUP_ID: 'TEST_CLASS' };
    deployed = {
      ...local,
      ENVIRONMENT: 'test',
      ['TEST_LOGIN_' + 'KEY']: LOGIN_KEY,
      ['SESSION_' + 'SECRET']: 'unit-test-session-fixture',
    };
  });

  const signIn = (env, fields, { base = LOCAL, headers = { origin: base }, app = site } = {}) =>
    app.request(
      `${base}/test-login`,
      { method: 'POST', body: new URLSearchParams(fields), headers },
      env
    );

  const sessionOf = async (env, response) => {
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const reply = await site.request(`${LOCAL}/api/auth/session`, { headers: { cookie } }, env);
    return { status: reply.status, body: await reply.json() };
  };

  const rows = (table) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

  it('signs a student in through the normal session check', async () => {
    const response = await signIn(local, { account: 'student' });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/?intro=0');
    const { status, body } = await sessionOf(local, response);
    assert.equal(status, 200);
    assert.equal(body.user.seatNumber, 10);
    assert.equal(body.user.isAdmin, false);
  });

  it('keeps students out of admin settings and lets the admin in', async () => {
    for (const [account, expected] of [['student', 403], ['admin', 200]]) {
      const cookie = (await signIn(local, { account })).headers.get('set-cookie').split(';')[0];
      const reply = await site.request(`${LOCAL}/api/settings`, { headers: { cookie } }, local);
      assert.equal(reply.status, expected, account);
    }
  });

  it('keeps a seat the test student chose earlier', async () => {
    const cookie = (await signIn(local, { account: 'new-student' })).headers.get('set-cookie').split(';')[0];
    const saved = await site.request(
      `${LOCAL}/api/user/profile`,
      {
        method: 'POST',
        headers: { cookie, origin: LOCAL, 'content-type': 'application/json' },
        body: JSON.stringify({ seatNumber: 27 }),
      },
      local
    );
    assert.equal(saved.status, 200);
    const again = await sessionOf(local, await signIn(local, { account: 'new-student' }));
    assert.equal(again.body.user.seatNumber, 27);
  });

  it('does not exist in the production app, whatever the settings say', async () => {
    const production = createApp();
    for (const env of [local, deployed]) {
      const page = await production.request(`${LOCAL}/test-login`, {}, env);
      assert.equal(page.status, 404);
      const post = await signIn(env, { account: 'admin', key: LOGIN_KEY }, { app: production });
      assert.equal(post.status, 404);
    }
    assert.equal(rows('sessions'), 0);
    const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
    assert.match(config, /^main = "worker\/src\/index\.ts"$/m);
  });

  it('is closed on a public host in local mode and in any other environment', async () => {
    const cases = [
      [local, DEPLOYED],
      [{ ...local, ENVIRONMENT: 'production' }, LOCAL],
      [{ ...local, ENVIRONMENT: undefined }, LOCAL],
      [{ ...deployed, ['TEST_LOGIN_' + 'KEY']: 'short' }, DEPLOYED],
      [{ ...deployed, ['SESSION_' + 'SECRET']: '' }, DEPLOYED],
    ];
    for (const [env, base] of cases) {
      assert.equal((await signIn(env, { account: 'admin', key: 'short' }, { base })).status, 404);
    }
    assert.equal(rows('sessions'), 0);
  });

  it('asks for the key on a deployed test site', async () => {
    const options = { base: DEPLOYED };
    assert.equal((await signIn(deployed, { account: 'admin' }, options)).status, 401);
    assert.equal((await signIn(deployed, { account: 'admin', key: 'wrong' }, options)).status, 401);
    assert.equal(rows('sessions'), 0);
    const ok = await signIn(deployed, { account: 'admin', key: LOGIN_KEY }, options);
    assert.equal(ok.status, 303);
  });

  it('refuses a database that holds a real class', async () => {
    db.sqlite
      .prepare('INSERT INTO line_group_members (group_id, user_id) VALUES (?, ?)')
      .run('C_REAL_CLASS', 'U_REAL');
    assert.equal((await signIn(local, { account: 'admin' })).status, 409);
    assert.equal(rows('sessions'), 0);
    assert.equal(rows('admin_users'), 0);
  });

  it('refuses a real group id, another site and an unknown account', async () => {
    assert.equal((await signIn({ ...local, LINE_GROUP_ID: 'C_REAL' }, { account: 'admin' })).status, 409);
    const foreign = { headers: { origin: 'https://evil.example' } };
    assert.equal((await signIn(local, { account: 'admin' }, foreign)).status, 403);
    assert.equal((await signIn(local, { account: 'nobody' })).status, 400);
    assert.equal(rows('sessions'), 0);
  });
});
