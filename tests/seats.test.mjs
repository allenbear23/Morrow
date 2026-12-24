import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestSite } from '../worker/src/testSite.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

const SITE = 'http://localhost:8788';

describe('choosing a seat number', () => {
  let env;
  let site;

  beforeEach(() => {
    clearIsolateCache();
    env = { DB: createSqliteD1(), ENVIRONMENT: 'local', LINE_GROUP_ID: 'TEST_CLASS' };
    site = createTestSite();
  });

  const signIn = async (account) => {
    const reply = await site.request(
      `${SITE}/test-login`,
      { method: 'POST', body: new URLSearchParams({ account }), headers: { origin: SITE } },
      env
    );
    return reply.headers.get('set-cookie').split(';')[0];
  };

  const choose = async (cookie, seatNumber) => {
    const reply = await site.request(
      `${SITE}/api/user/profile`,
      {
        method: 'POST',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ seatNumber }),
      },
      env
    );
    return { status: reply.status, body: await reply.json() };
  };

  const seats = () =>
    env.DB.sqlite.prepare('SELECT seat_number AS seat FROM users ORDER BY user_id').all().map((row) => row.seat);

  it('refuses a number another member already has and changes nothing', async () => {
    await signIn('student'); // Has number 10.
    const newcomer = await signIn('new-student');
    const before = seats();
    const { status, body } = await choose(newcomer, 10);
    assert.equal(status, 409);
    assert.equal(body.code, 'SEAT_TAKEN');
    assert.ok(body.error.includes('10 號'));
    assert.deepEqual(seats(), before);
  });

  it('accepts a free number, the same number again, and giving it up', async () => {
    await signIn('student');
    const newcomer = await signIn('new-student');
    for (const seat of [11, 11, null]) {
      const { status, body } = await choose(newcomer, seat);
      assert.equal(status, 200);
      assert.equal(body.user.seatNumber, seat);
    }
  });

  it('lets a member keep a number that was already shared before this rule', async () => {
    const student = await signIn('student');
    await signIn('new-student');
    env.DB.sqlite.exec('UPDATE users SET seat_number = 10');
    assert.equal((await choose(student, 10)).status, 200);
  });
});
