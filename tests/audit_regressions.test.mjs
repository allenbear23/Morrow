import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { getAllTodos, saveAllTodos, upsertLineGroupMember } from '../worker/src/db/repositories.ts';
import { getFixedGroupSeatsForDate } from '../worker/src/services/seatReminders.ts';
import { DateKeySchema } from '../shared/contracts.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

const LINE_CHANNEL_SECRET = 'regression-line-secret';

function signLineBody(body) {
  return crypto.createHmac('sha256', LINE_CHANNEL_SECRET).update(body).digest('base64');
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    SITE_URL: 'https://morrow.test',
    SESSION_SECRET: 'audit-reg-session-secret-32-chars-minimum!!',
    LINE_CHANNEL_SECRET,
    LINE_CHANNEL_ACCESS_TOKEN: 'line-access-token',
    LINE_GROUP_ID: 'C_CLASS_GROUP',
    ADMIN_USER_IDS: 'U_ENV_ADMIN',
    ENVIRONMENT: 'test',
    TRUST_CLOUDFLARE: '1',
    ...overrides,
  };
}

describe('Audit regression suite (SEC-01/03/04/07/08, LOG-04/07/12/13/17)', () => {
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

  it('SEC-01 & LOG-04: gates /課表 in DMs/unrelated groups and only records last_daily_schedule_date on successful class reply', async () => {
    const replies = [];
    let replyStatus = 200;
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      if (href.includes('/v2/bot/message/reply')) {
        replies.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response(replyStatus === 200 ? '{}' : 'fail', { status: replyStatus });
      }
      if (href.includes('/v2/bot/group/C_CLASS_GROUP/member/U_OUTSIDER')) {
        return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
      }
      return new Response('{}', { status: 200 });
    };

    const sendWebhook = (event) => {
      const body = JSON.stringify({ events: [event] });
      return app.fetch(
        new Request('https://morrow.test/api/webhook', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-line-signature': signLineBody(body),
          },
          body,
        }),
        env
      );
    };

    // Non-admin in an unrelated group is rejected (no reply).
    await sendWebhook({
      type: 'message',
      webhookEventId: 'ev-unrelated-group',
      replyToken: 'rt-1',
      source: { type: 'group', groupId: 'C_OTHER_GROUP', userId: 'U_OUTSIDER' },
      message: { type: 'text', text: '/課表' },
    });
    assert.equal(replies.length, 0);

    // Non-member in a 1-on-1 DM is rejected (no reply).
    await sendWebhook({
      type: 'message',
      webhookEventId: 'ev-outsider-dm',
      replyToken: 'rt-2',
      source: { type: 'user', userId: 'U_OUTSIDER' },
      message: { type: 'text', text: '/課表' },
    });
    assert.equal(replies.length, 0);

    // Verified class member in a 1-on-1 DM is allowed (does NOT write last_daily_schedule_date).
    await upsertLineGroupMember(env, 'C_CLASS_GROUP', 'U_MEMBER_1', 'active');
    await sendWebhook({
      type: 'message',
      webhookEventId: 'ev-member-dm',
      replyToken: 'rt-3',
      source: { type: 'user', userId: 'U_MEMBER_1' },
      message: { type: 'text', text: '/課表' },
    });
    assert.equal(replies.length, 1);
    assert.equal(db.sqlite.prepare("SELECT value FROM settings WHERE key = 'last_daily_schedule_date'").get(), undefined);

    // Class group /課表 when LINE reply fails must NOT mark last_daily_schedule_date.
    replyStatus = 500;
    await sendWebhook({
      type: 'message',
      webhookEventId: 'ev-class-fail',
      replyToken: 'rt-4',
      source: { type: 'group', groupId: 'C_CLASS_GROUP', userId: 'U_MEMBER_1' },
      message: { type: 'text', text: '/課表' },
    });
    assert.equal(db.sqlite.prepare("SELECT value FROM settings WHERE key = 'last_daily_schedule_date'").get(), undefined);

    // Class group /課表 when LINE reply succeeds DOES record last_daily_schedule_date.
    replyStatus = 200;
    await sendWebhook({
      type: 'message',
      webhookEventId: 'ev-class-ok',
      replyToken: 'rt-5',
      source: { type: 'group', groupId: 'C_CLASS_GROUP', userId: 'U_MEMBER_1' },
      message: { type: 'text', text: '/課表' },
    });
    const marked = db.sqlite.prepare("SELECT value FROM settings WHERE key = 'last_daily_schedule_date'").get();
    assert.ok(marked && /^\d{4}-\d{2}-\d{2}$/.test(marked.value));
  });

  it('LOG-04 & LOG-17: manual /api/reminder/send does not overwrite last_daily_schedule_date and custom date bypasses bridge', async () => {
    const admin = await createSession(env, { userId: 'U_ENV_ADMIN', displayName: 'Admin', isAdmin: true, isEnvAdmin: true });
    db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('secondary_bot_enabled', '1')").run();
    db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('secondary_bot_url', 'https://bridge.example.test')").run();
    db.sqlite.prepare("INSERT OR REPLACE INTO line_groups (group_id, group_name) VALUES ('C_CLASS_GROUP', 'TestClass')").run();
    const bridgeEnv = makeEnv(db, { SECONDARY_BOT_TOKEN: 'bridge-secret-token' });

    const fetchedUrls = [];
    globalThis.fetch = async (url) => {
      fetchedUrls.push(String(url));
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const res = await app.fetch(
      new Request('https://morrow.test/api/reminder/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: '2026-09-23', targetGroupId: 'C_CLASS_GROUP' }),
      }),
      bridgeEnv
    );
    assert.equal(res.status, 200);
    assert.equal(fetchedUrls.some((u) => u.includes('bridge.example.test')), false, 'custom date must bypass bridgeTrigger');
    assert.equal(fetchedUrls.some((u) => u.includes('api.line.me/v2/bot/message/push')), true);
    assert.equal(
      db.sqlite.prepare("SELECT value FROM settings WHERE key = 'last_daily_schedule_date'").get(),
      undefined,
      'manual forceSend must not overwrite last_daily_schedule_date'
    );
  });

  it('SEC-03 & SEC-04: guest cookie reuses guestId across mints and X-Desk-Key header is rate-limited', async () => {
    const admin = await createSession(env, { userId: 'U_ENV_ADMIN', displayName: 'Admin', isAdmin: true, isEnvAdmin: true });
    const qrRes = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(qrRes.status, 200);
    const qrToken = (await qrRes.json()).data.token;

    const firstMint = await app.fetch(
      new Request('https://morrow.test/api/music/guest', {
        method: 'POST',
        headers: { 'X-Music-Qr-Token': qrToken },
      }),
      env
    );
    assert.equal(firstMint.status, 200);
    const setCookie = firstMint.headers.get('set-cookie') ?? '';
    const cookieMatch = /morrow_music_guest=([^;]+)/.exec(setCookie);
    assert.ok(cookieMatch, 'expected morrow_music_guest HttpOnly cookie');
    const firstId = (await firstMint.json()).data.guestId;

    // Minting again while presenting the cookie reuses the exact same guestId (prevents Sybil rotation).
    const secondMint = await app.fetch(
      new Request('https://morrow.test/api/music/guest', {
        method: 'POST',
        headers: { 'X-Music-Qr-Token': qrToken, Cookie: `morrow_music_guest=${cookieMatch[1]}` },
      }),
      env
    );
    assert.equal(secondMint.status, 200);
    assert.equal((await secondMint.json()).data.guestId, firstId);

    // SEC-04: X-Desk-Key header is strictly rate-limited (10 req / 5 min per IP -> 11th returns 429).
    let lastStatus = 0;
    for (let i = 0; i < 11; i += 1) {
      const probe = await app.fetch(
        new Request('https://morrow.test/api/music/state', {
          headers: { 'X-Desk-Key': `BAD-00${i}`, 'CF-Connecting-IP': '198.51.100.42' },
        }),
        env
      );
      lastStatus = probe.status;
    }
    assert.equal(lastStatus, 429);
  });

  it('SEC-07, LOG-07 & LOG-13: strips non-admin todo source, revokes superseded contribution on edit, and allows deleting sole todo', async () => {
    await upsertLineGroupMember(env, 'C_CLASS_GROUP', 'U_TODO_MEM', 'active');
    const member = await createSession(env, { userId: 'U_TODO_MEM', displayName: 'Todo Member', isAdmin: false, isEnvAdmin: false });
    const createdAt = '2026-09-10T08:00:00.000Z';

    // Non-admin attempts to spoof a Google Classroom source URL.
    const createRes = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          todos: {
            'w1_1-1': [
              {
                text: '數學作業 P.10',
                category: 'homework',
                done: false,
                createdAt,
                source: {
                  type: 'google_classroom',
                  courseName: '數學',
                  itemKey: 'course:1:work:1',
                  url: 'https://classroom.google.com/c/123',
                },
              },
            ],
          },
        }),
      }),
      env
    );
    assert.equal(createRes.status, 200);
    const saved = await getAllTodos(env);
    assert.equal(saved['w1_1-1'].length, 1);
    assert.equal(saved['w1_1-1'][0].source, undefined, 'non-admin client-supplied source must be stripped');

    const contribAfterCreate = db.sqlite
      .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(points), 0) AS pts FROM contributions WHERE user_id = 'U_TODO_MEM'")
      .get();
    assert.equal(contribAfterCreate.n, 1);
    assert.equal(contribAfterCreate.pts, 2);

    // LOG-07: Editing the same item (same author + createdAt, changed text) revokes superseded contribution key.
    const editRes = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          todos: {
            'w1_1-1': [
              {
                text: '數學作業 P.10-12',
                category: 'homework',
                done: false,
                createdAt,
                author: { userId: 'U_TODO_MEM', displayName: 'Todo Member' },
              },
            ],
          },
        }),
      }),
      env
    );
    assert.equal(editRes.status, 200);
    const contribAfterEdit = db.sqlite
      .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(points), 0) AS pts FROM contributions WHERE user_id = 'U_TODO_MEM'")
      .get();
    assert.equal(contribAfterEdit.n, 1, 'editing a todo must not farm duplicate contribution rows');
    assert.equal(contribAfterEdit.pts, 2);

    // LOG-13: Deleting the sole remaining todo succeeds instead of silent fake-200 no-op.
    const deleteRes = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ todos: {} }),
      }),
      env
    );
    assert.equal(deleteRes.status, 200);
    assert.deepEqual(await getAllTodos(env), {});
  });

  it('LOG-12: rejects impossible calendar dates (2026-02-30) and normalizes non-Monday anchor_week_start', async () => {
    assert.equal(DateKeySchema.safeParse('2026-02-30').success, false);
    assert.equal(DateKeySchema.safeParse('2026-02-28').success, true);

    const admin = await createSession(env, { userId: 'U_ENV_ADMIN', displayName: 'Admin', isAdmin: true, isEnvAdmin: true });
    const badPreview = await app.fetch(
      new Request('https://morrow.test/api/reminder/preview?referenceDate=2026-02-30', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(badPreview.status, 400);

    // Non-Monday anchor_week_start ('2026-09-02' is Wednesday) normalizes to Monday '2026-08-31'
    // so both Monday and Wednesday of that week select group 0, and next Monday selects group 1.
    const state = { fixed_groups: [[1, 2], [3, 4]], anchor_week_start: '2026-09-02' };
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-08-31'), [1, 2]);
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-09-04'), [1, 2]);
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-09-07'), [3, 4]);
  });

  it('SEC-08: enforces quick-slides per-user active file quota (5 max for non-admins)', async () => {
    await upsertLineGroupMember(env, 'C_CLASS_GROUP', 'U_SLIDE_MEM', 'active');
    const member = await createSession(env, { userId: 'U_SLIDE_MEM', displayName: 'Slide Member', isAdmin: false, isEnvAdmin: false });
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);

    const uploadOne = (idx) => {
      const form = new FormData();
      form.append('title', `Quick Slide ${idx}`);
      form.append('file', new File([pdfBytes], `slide-${idx}.pdf`, { type: 'application/pdf' }));
      return app.fetch(
        new Request('https://morrow.test/api/quick-slides', {
          method: 'POST',
          headers: { Authorization: `Bearer ${member.token}` },
          body: form,
        }),
        env
      );
    };

    for (let i = 1; i <= 5; i += 1) {
      const res = await uploadOne(i);
      assert.equal(res.status, 201, `upload #${i} should succeed`);
    }

    const sixth = await uploadOne(6);
    assert.equal(sixth.status, 400);
    assert.equal((await sixth.json()).code, 'USER_QUOTA_EXCEEDED');
  });
});
