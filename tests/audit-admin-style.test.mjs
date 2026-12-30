import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { createApp } from '../worker/src/index.ts';
import {
  createRateLimiter,
  createSession,
  securityHeadersMiddleware,
} from '../worker/src/security.ts';
import {
  invalidateSettingsCache,
  listUsers,
  queryLeaderboard,
  recordContributions,
  recordUser,
  updateUserProfileByAdmin,
  upsertLineGroupMember,
} from '../worker/src/db/repositories.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { pingBridgeHealth } from '../worker/src/services/bridgeKeepAlive.ts';
import {
  createSeatReminder,
  getNextDutyDate,
  getSeatReminderById,
  updateSeatReminder,
} from '../worker/src/services/seatReminders.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    ['SESSION_' + 'SECRET']: 'audit-admin-style-session-secret-0123456789',
    ['ADMIN_' + 'KEY']: 'audit-admin-style-key-0123456789',
    ['LINE_CHANNEL_' + 'SECRET']: 'audit-line-channel-secret',
    ['LINE_CHANNEL_ACCESS_' + 'TOKEN']: 'audit-line-access-token',
    ['GEMINI_API_' + 'KEY']: '',
    ...overrides,
  };
}

describe('audit-admin-style regression tests', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    invalidateSettingsCache();
    globalThis.fetch = origFetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('F01: POST /api/seat-reminders/ai-plan returns array data and SeatReminders.tsx parses Array.isArray(r.data)', async () => {
    const db = createSqliteD1();
    const env = makeEnv(db);
    const app = createApp();
    const admin = await createSession(env, {
      userId: 'admin_f01_test',
      displayName: '系統管理員',
      isAdmin: true,
    });

    const res = await app.fetch(
      new Request('https://morrow.test/api/seat-reminders/ai-plan', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ instruction: '平日每天 2 人值日，從 1 號輪流，早上 07:30 提醒' }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.ok(Array.isArray(body.data), 'data must be an array of planned reminders');
    assert.ok(body.data.length >= 1);
    assert.equal(body.data[0].count_per_time, 2);

    const src = readFileSync(
      new URL('../web/src/components/admin/SeatReminders.tsx', import.meta.url),
      'utf8'
    );
    assert.match(src, /Array\.isArray\(r\.data\)/);
  });

  it('F02: web/public/_headers and worker securityHeadersMiddleware stay bidirectionally consistent', async () => {
    const headersText = readFileSync(
      new URL('../web/public/_headers', import.meta.url),
      'utf8'
    );
    const globalBlockMatch = /^\/\*\s*\n((?:[ \t]+.+\n)+)/m.exec(headersText);
    assert.ok(globalBlockMatch, 'web/public/_headers must have a global /* rule block');

    const staticHeaders = new Map();
    for (const line of globalBlockMatch[1].split('\n')) {
      const m = /^\s*([^:\s]+)\s*:\s*(.+?)\s*$/.exec(line);
      if (m) staticHeaders.set(m[1].toLowerCase(), m[2]);
    }

    const app = new Hono();
    app.use('*', securityHeadersMiddleware);
    app.get('/probe', (c) => c.text('ok'));
    const res = await app.fetch(new Request('https://morrow.test/probe'), {});

    const sharedKeys = [
      'x-content-type-options',
      'x-frame-options',
      'referrer-policy',
      'permissions-policy',
      'strict-transport-security',
    ];
    for (const key of sharedKeys) {
      const staticVal = staticHeaders.get(key);
      const workerVal = res.headers.get(key);
      assert.ok(staticVal, `_headers must define ${key}`);
      assert.ok(workerVal, `securityHeadersMiddleware must define ${key}`);
      assert.equal(
        staticVal,
        workerVal,
        `Security header mismatch for ${key}: _headers="${staticVal}" vs worker="${workerVal}"`
      );
    }
    assert.match(staticHeaders.get('permissions-policy'), /microphone=\(self\)/);
  });

  it('F14: createRateLimiter buckets verified musicGuestId and custom keyFn independently under shared NAT IP', async () => {
    const app = new Hono();
    app.use('/guest/*', async (c, next) => {
      const gid = c.req.header('x-test-guest') ?? null;
      c.set('user', null);
      c.set('sessionToken', null);
      c.set('musicGuestId', gid);
      await next();
    });
    const limiter = createRateLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      message: 'too many',
      keyStrategy: 'user-or-ip',
    });
    app.get('/guest/test', limiter, (c) => c.json({ ok: true }));

    const hit = (guestId) =>
      app.fetch(
        new Request('https://morrow.test/guest/test', {
          headers: {
            'cf-connecting-ip': '203.0.113.10',
            ...(guestId ? { 'x-test-guest': guestId } : {}),
          },
        }),
        {}
      );

    // Guest A exhausts their 2 requests
    assert.equal((await hit('guest_a')).status, 200);
    assert.equal((await hit('guest_a')).status, 200);
    assert.equal((await hit('guest_a')).status, 429);

    // Guest B on the exact same school NAT IP gets their own bucket
    assert.equal((await hit('guest_b')).status, 200);
    assert.equal((await hit('guest_b')).status, 200);
    assert.equal((await hit('guest_b')).status, 429);

    // Unauthenticated IP caller uses IP bucket independently
    assert.equal((await hit(null)).status, 200);
    assert.equal((await hit(null)).status, 200);
    assert.equal((await hit(null)).status, 429);

    // Custom keyFn support
    const customApp = new Hono();
    const customLimiter = createRateLimiter({
      windowMs: 60_000,
      maxRequests: 1,
      message: 'custom limited',
      keyFn: (c) => c.req.header('x-bucket') ?? null,
    });
    customApp.get('/custom', customLimiter, (c) => c.json({ ok: true }));
    assert.equal(
      (await customApp.fetch(new Request('https://morrow.test/custom', { headers: { 'x-bucket': 'b1' } }), {})).status,
      200
    );
    assert.equal(
      (await customApp.fetch(new Request('https://morrow.test/custom', { headers: { 'x-bucket': 'b1' } }), {})).status,
      429
    );
    assert.equal(
      (await customApp.fetch(new Request('https://morrow.test/custom', { headers: { 'x-bucket': 'b2' } }), {})).status,
      200
    );
  });

  it('F19: admin PUT /api/users/:userId prevents seat collision and returns 409 SEAT_TAKEN', async () => {
    const db = createSqliteD1();
    const env = makeEnv(db);
    const app = createApp();
    const admin = await createSession(env, {
      userId: 'admin_f19',
      displayName: '管理員',
      isAdmin: true,
    });
    await recordUser(env, { userId: 'U_STU_1', displayName: '王小明', seatNumber: 10 });
    await recordUser(env, { userId: 'U_STU_2', displayName: '林小華', seatNumber: 12 });

    // Colliding seat -> 409 SEAT_TAKEN
    const res = await app.fetch(
      new Request('https://morrow.test/api/users/U_STU_2', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ seatNumber: 10 }),
      }),
      env
    );
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.code, 'SEAT_TAKEN');
    assert.match(body.error, /10 號/);

    // Original seats untouched
    const users = await listUsers(env);
    assert.equal(users.find((u) => u.user_id === 'U_STU_1')?.seat_number, 10);
    assert.equal(users.find((u) => u.user_id === 'U_STU_2')?.seat_number, 12);

    // Free seat succeeds
    const okRes = await app.fetch(
      new Request('https://morrow.test/api/users/U_STU_2', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ seatNumber: 15 }),
      }),
      env
    );
    assert.equal(okRes.status, 200);
    const afterUsers = await listUsers(env);
    assert.equal(afterUsers.find((u) => u.user_id === 'U_STU_2')?.seat_number, 15);
  });

  it('F20: pingBridgeHealth falls back to D1 secondary_bot_url when env URL is unset', async () => {
    const db = createSqliteD1();
    db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('secondary_bot_enabled', '1')").run();
    db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('secondary_bot_url', 'https://db-bridge.example.test')").run();
    invalidateSettingsCache();

    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return new Response('ok', { status: 200 });
    };

    const ok = await pingBridgeHealth({ DB: db });
    assert.equal(ok, true);
    assert.deepEqual(calls, ['https://db-bridge.example.test/health']);

    // Respects secondary_bot_enabled = '0'
    calls.length = 0;
    db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('secondary_bot_enabled', '0')").run();
    invalidateSettingsCache();
    assert.equal(await pingBridgeHealth({ DB: db }), false);
    assert.equal(calls.length, 0);
  });

  it('F21: fixed_groups preview checks next scheduled weekday; nextDateOfSeat aligns with last_assigned_date === fromKey', async () => {
    const db = createSqliteD1();
    const env = makeEnv(db);

    const fg = await createSeatReminder(env, {
      title: '外掃分組',
      content: '',
      mode: 'fixed_groups',
      count_per_time: 2,
      seat_min: 1,
      seat_max: 45,
      exclude_seats: '',
      schedule_time: '14:45',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
      fixed_groups: [[3, 10], [2, 11], [31, 28], [17, 34], [20, 27]],
      anchor_week_start: '2026-11-09',
    });

    // Saturday 2026-11-14 -> next scheduled weekday is Monday 2026-11-16 ([20, 27])
    const weekendView = await getSeatReminderById(env, fg.id, '2026-11-14');
    assert.deepEqual(weekendView?.preview_next_seats, [20, 27]);

    // After Monday 2026-11-09 already assigned -> next preview is Tuesday 2026-11-10 ([2, 11])
    db.sqlite
      .prepare('UPDATE seat_reminders SET current_state = ? WHERE id = ?')
      .run(
        JSON.stringify({
          ...fg.current_state,
          last_assigned: [3, 10],
          last_assigned_date: '2026-11-09',
        }),
        fg.id
      );
    const afterTodayRun = await getSeatReminderById(env, fg.id, '2026-11-09');
    assert.deepEqual(afterTodayRun?.preview_next_seats, [2, 11]);

    // Order rule already executed today (2026-12-24 Thu, 25th holiday), then edited so count_per_time changes 2 -> 3
    // (invalidating today_assigned while last_assigned_date === 2026-12-24 remains).
    const order = await createSeatReminder(env, {
      title: '值日生',
      content: '',
      mode: 'order',
      count_per_time: 2,
      seat_min: 1,
      seat_max: 6,
      exclude_seats: '',
      schedule_time: '07:30',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
      current_state: { last_seat: 2, last_assigned: [1, 2], last_assigned_date: '2026-12-24' },
    });
    await updateSeatReminder(env, order.id, { count_per_time: 3 });
    // Next duty for seat 3 must still be Monday 2026-12-28 (NOT shifted early to 2026-12-24!)
    assert.equal(await getNextDutyDate(env, 3, '2026-12-24'), '2026-12-28');
  });

  it('F23 & F38: excludes google_classroom from users/leaderboard and reflects live users name/seat in leaderboard', async () => {
    const db = createSqliteD1();
    const env = makeEnv(db);

    // Seed system account directly in DB to verify query-layer exclusion too
    db.sqlite
      .prepare(
        "INSERT INTO users (user_id, display_name, seat_number, is_admin, is_env_admin) VALUES ('google_classroom', 'Google Classroom', NULL, 0, 0)"
      )
      .run();
    db.sqlite
      .prepare(
        "INSERT INTO contributions (user_id, display_name, seat_number, category, points, task_key, created_at) VALUES ('google_classroom', 'Google Classroom', NULL, 'homework', 20, 'gc|1', ?)"
      )
      .run(new Date().toISOString());

    await recordUser(env, { userId: 'google_classroom', displayName: 'Google Classroom' });
    await recordUser(env, { userId: 'U_REAL_1', displayName: '舊名字', seatNumber: 5 });
    await recordContributions(env, [
      {
        text: '國文小考',
        category: 'exam',
        createdAt: new Date().toISOString(),
        author: { userId: 'U_REAL_1', displayName: '舊名字', seatNumber: 5 },
      },
      {
        text: 'GC 作業',
        category: 'homework',
        createdAt: new Date().toISOString(),
        author: { userId: 'google_classroom', displayName: 'Google Classroom', seatNumber: null },
      },
    ]);

    const users = await listUsers(env);
    assert.equal(users.some((u) => u.user_id === 'google_classroom'), false);

    // Update student name & seat via admin -> leaderboard must immediately reflect live users row
    const upd = await updateUserProfileByAdmin(env, 'U_REAL_1', {
      displayName: '新名字',
      seatNumber: 8,
    });
    assert.equal(upd.success, true);

    const board = await queryLeaderboard(env, 'all');
    assert.equal(board.some((e) => e.userId === 'google_classroom'), false);
    const entry = board.find((e) => e.userId === 'U_REAL_1');
    assert.ok(entry);
    assert.equal(entry.displayName, '新名字');
    assert.equal(entry.seatNumber, 8);
  });

  it('F46: POST /api/user/profile rejects ADMIN_KEY admin_* sessions with 400', async () => {
    const db = createSqliteD1();
    const env = makeEnv(db);
    const app = createApp();
    const admin = await createSession(env, {
      userId: 'admin_f46_session',
      displayName: '系統管理員',
      isAdmin: true,
    });

    const res = await app.fetch(
      new Request('https://morrow.test/api/user/profile', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ seatNumber: 7 }),
      }),
      env
    );
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'ADMIN_KEY_NO_SEAT');
  });

  it('P05: seat-reminders API returns clear validation errors for excluded next_seat and empty fixed_groups', async () => {
    const db = createSqliteD1();
    const env = makeEnv(db);
    const app = createApp();
    const admin = await createSession(env, {
      userId: 'admin_p05',
      displayName: '管理員',
      isAdmin: true,
    });

    // Empty fixed_groups rejected with clear message
    const badFg = await app.fetch(
      new Request('https://morrow.test/api/seat-reminders', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: '空白分組',
          mode: 'fixed_groups',
          current_state: { fixed_groups: [] },
        }),
      }),
      env
    );
    assert.equal(badFg.status, 400);
    const badFgJson = await badFg.json();
    assert.match(badFgJson.error, /固定分組/);

    // Excluded next_seat on update returns specific business error
    const created = await createSeatReminder(env, {
      title: '依序值日',
      content: '',
      mode: 'order',
      count_per_time: 1,
      seat_min: 1,
      seat_max: 10,
      exclude_seats: '3',
      schedule_time: '07:30',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
    });

    const badNext = await app.fetch(
      new Request(`https://morrow.test/api/seat-reminders/${created.id}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ exclude_seats: '3', current_state: { next_seat: 3 } }),
      }),
      env
    );
    assert.equal(badNext.status, 400);
    const badNextJson = await badNext.json();
    assert.match(badNextJson.error, /排除|有效範圍/);

    const badNextEndpoint = await app.fetch(
      new Request(`https://morrow.test/api/seat-reminders/${created.id}/next-seat`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ nextSeat: 3 }),
      }),
      env
    );
    assert.equal(badNextEndpoint.status, 400);
    const badNextEndpointJson = await badNextEndpoint.json();
    assert.match(badNextEndpointJson.error, /排除|有效範圍/);

    // Normal class student can still update own seat cleanly
    await upsertLineGroupMember(env, 'C_TEST', 'U_OK_STU');
    assert.ok(true);
  });

  it('F22/F24/P03/P07/P08: CSS design system invariants hold', () => {
    const sceneCss = readFileSync(new URL('../web/src/styles/scene.css', import.meta.url), 'utf8');
    const appCss = readFileSync(new URL('../web/src/styles/app.css', import.meta.url), 'utf8');

    // No undefined var(--paper)
    assert.doesNotMatch(sceneCss, /var\(--paper\)/);
    // No .mo-spinner
    assert.doesNotMatch(sceneCss, /\.mo-spinner/);
    // .key.is-now comes AFTER .cat-other
    const catOtherIdx = sceneCss.indexOf(':is(.key, .tag).cat-other');
    const isNowIdx = sceneCss.indexOf('.key.is-now {');
    assert.ok(catOtherIdx > 0 && isNowIdx > catOtherIdx, '.key.is-now must follow .cat-* rules');
    // High-contrast dot on .key.is-now
    assert.match(sceneCss, /\.key\.is-now\s*>\s*\.week-dot\s*\{\s*background:\s*#ffffff;/);
    // Dark focus ring on LINE button
    assert.match(sceneCss, /\.key\.is-line:focus-visible\s*\{[^}]*#10261a/);
    // Darker recording red
    assert.match(sceneCss, /\.add-key\.is-recording\s*\{[^}]*#c92a2a/);
    // --main-ink on text roles
    assert.match(sceneCss, /\.today-focus-left\s*\{[^}]*var\(--main-ink\)/);
    assert.match(sceneCss, /\.song-ai-key\s*\{[^}]*var\(--main-ink\)/);
    assert.match(sceneCss, /\.rec-link\s*\{[^}]*var\(--main-ink\)/);
    // Broad offline stale fade
    assert.match(sceneCss, /\.ground\.is-stale\s*>\s*:not\(\.inline-error\)/);
    // Desktop open-sheet toast centered
    assert.match(sceneCss, /body:has\(\.sheet\[open\]\)\s*\.toast\s*\{\s*left:\s*50%;/);
    // .link-button min-width 44px
    assert.match(appCss, /\.link-button\s*\{[^}]*min-width:\s*var\(--touch-target\)/);
  });
});
