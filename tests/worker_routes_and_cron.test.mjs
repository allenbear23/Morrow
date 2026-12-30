import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import {
  createPendingTask,
  getAllTodos,
  getMonthlyPushCount,
  invalidateSettingsCache,
  recordContributions,
  recordUser,
  saveAllTodos,
  touchUserLastSeen,
  upsertLineGroupMember,
} from '../worker/src/db/repositories.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { runScheduledCron } from '../worker/src/services/cron.ts';
import { deleteTasksFromTodos } from '../worker/src/services/aiParser.ts';
import { recordAuditLog } from '../worker/src/services/auditLog.ts';
import { createSeatReminder, getSeatReminderById } from '../worker/src/services/seatReminders.ts';
import {
  HealthResponseSchema,
  LeaderboardResponseSchema,
  PublicConfigResponseSchema,
  SecondaryBotStatusResponseSchema,
} from '../shared/contracts.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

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

describe('worker routes, contributions, caching, assets & cron', () => {
  let db;
  let env;
  let app;
  const origFetch = globalThis.fetch;
  const CLASS_GROUP = 'C_TEST_GROUP';

  beforeEach(() => {
    clearIsolateCache();
    invalidateSettingsCache();
    db = new InMemoryD1Database();
    env = makeEnv(db);
    // Class data is restricted to members of the configured LINE group.
    db.tables.settings.set('line_group_id', CLASS_GROUP);
    invalidateSettingsCache();
    app = createApp();
  });

  async function createClassStudent(options) {
    const session = await createSession(env, { ...options, isAdmin: false });
    await upsertLineGroupMember(env, CLASS_GROUP, options.userId);
    return session;
  }

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('serves /health, /api/public-config, /tutorial redirect, and font/woff2 immutable asset headers', async () => {
    const healthRes = await app.fetch(new Request('https://morrow.test/health'), env);
    assert.equal(healthRes.status, 200);
    const healthJson = HealthResponseSchema.parse(await healthRes.json());
    assert.equal(healthJson.dbOk, true);

    const pubRes = await app.fetch(new Request('https://morrow.test/api/public-config'), env);
    assert.equal(pubRes.status, 200);
    const pubJson = PublicConfigResponseSchema.parse(await pubRes.json());
    assert.equal(pubJson.data.liffId, '2011704805-ONtwaq84');
    assert.equal(pubJson.data.secondaryBotReserved, true);

    const tutRes = await app.fetch(new Request('https://morrow.test/tutorial'), env);
    assert.equal(tutRes.status, 301);
    assert.equal(tutRes.headers.get('location'), '/guide/');

    const fontEnv = makeEnv(db, {
      ASSETS: {
        async fetch() {
          return new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' },
          });
        },
      },
    });
    const fontRes = await app.fetch(
      new Request('https://morrow.test/fonts/google-sans-latin-wght-normal.woff2'),
      fontEnv
    );
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers.get('Content-Type'), 'font/woff2');
    assert.equal(fontRes.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  });

  it('saves todos with anti-spoofing, awards points, builds leaderboard, and enforces revoke IDOR guard', async () => {
    const alice = await createClassStudent({
      userId: 'U_ALICE_001',
      displayName: 'Alice',
      seatNumber: 12,
    });
    const bob = await createClassStudent({
      userId: 'U_BOB_002',
      displayName: 'Bob',
      seatNumber: 15,
    });

    const saveRes = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          todos: {
            'w1_1-1': [
              {
                text: '[考試] 化學小考',
                category: 'exam',
                done: false,
                // Attempt to spoof Bob as author; server must stamp Alice
                author: { userId: 'U_BOB_002', displayName: 'Spoofed' },
                createdAt: '2026-09-01T01:00:00.000Z',
              },
              {
                text: '[作業] 習作練習',
                category: 'homework',
                done: false,
                createdAt: '2026-09-01T02:00:00.000Z',
              },
            ],
          },
        }),
      }),
      env
    );
    assert.equal(saveRes.status, 200);

    const lbRes = await app.fetch(
      new Request('https://morrow.test/api/leaderboard?period=all', {
        headers: { Authorization: `Bearer ${alice.token}` },
      }),
      env
    );
    assert.equal(lbRes.status, 200);
    const lbJson = LeaderboardResponseSchema.parse(await lbRes.json());
    assert.equal(lbJson.data.length, 1);
    assert.equal(lbJson.data[0].userId, 'U_ALICE_001');
    assert.equal(lbJson.data[0].points, 5); // 3 (exam) + 2 (homework)
    assert.equal(lbJson.data[0].examCount, 1);
    assert.equal(lbJson.data[0].homeworkCount, 1);

    // Bob cannot revoke Alice's contribution
    const bobRevokeRes = await app.fetch(
      new Request('https://morrow.test/api/contributions/revoke', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bob.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          items: [
            {
              text: '[考試] 化學小考',
              category: 'exam',
              author: { userId: 'U_ALICE_001' },
              createdAt: '2026-09-01T01:00:00.000Z',
            },
          ],
        }),
      }),
      env
    );
    assert.equal(bobRevokeRes.status, 403);

    // Alice can revoke her own contribution
    const aliceRevokeRes = await app.fetch(
      new Request('https://morrow.test/api/contributions/revoke', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          items: [
            {
              text: '[考試] 化學小考',
              category: 'exam',
              author: { userId: 'U_ALICE_001' },
              createdAt: '2026-09-01T01:00:00.000Z',
            },
          ],
        }),
      }),
      env
    );
    assert.equal(aliceRevokeRes.status, 200);
    const revJson = await aliceRevokeRes.json();
    assert.equal(revJson.removed, 1);
  });

  it('handles pending-task confirm and cancel atomically', async () => {
    const student = await createClassStudent({
      userId: 'U_CAROL_003',
      displayName: 'Carol',
      seatNumber: 8,
    });

    await createPendingTask(env, {
      id: 'pt_confirm_1',
      rawText: '明天第三節數學小考',
      createdByUserId: 'U_CAROL_003',
      tasks: [
        {
          date: '2026-09-01',
          week: 1,
          day_of_week: 2,
          day_name: '星期二',
          period: 6,
          period_name: '第六節',
          subject: '數學',
          slot_key: '6-2',
          category: 'exam',
          category_tag: '[考]',
          content: '數學小考',
          text: '數學小考',
        },
      ],
    });

    const getRes = await app.fetch(
      new Request('https://morrow.test/api/pending-task/pt_confirm_1', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(getRes.status, 200);

    const confirmRes = await app.fetch(
      new Request('https://morrow.test/api/confirm-pending-task', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 'pt_confirm_1' }),
      }),
      env
    );
    assert.equal(confirmRes.status, 200);
    const confirmJson = await confirmRes.json();
    assert.equal(confirmJson.count, 1);

    // Replay returns 404
    const replayRes = await app.fetch(
      new Request('https://morrow.test/api/confirm-pending-task', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 'pt_confirm_1' }),
      }),
      env
    );
    assert.equal(replayRes.status, 404);

    // Cancel flow
    await createPendingTask(env, {
      id: 'pt_cancel_1',
      rawText: 'cancel me',
      createdByUserId: 'U_CAROL_003',
      tasks: [],
    });
    const cancelRes = await app.fetch(
      new Request('https://morrow.test/api/cancel-pending-task', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 'pt_cancel_1' }),
      }),
      env
    );
    assert.equal(cancelRes.status, 200);
    const afterCancelGet = await app.fetch(
      new Request('https://morrow.test/api/pending-task/pt_cancel_1', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(afterCancelGet.status, 404);
  });

  it('requires login for all classmate data endpoints and ignores spoofed author on confirm', async () => {
    const student = await createClassStudent({
      userId: 'U_DANA_004',
      displayName: 'Dana',
      seatNumber: 9,
    });

    await createPendingTask(env, {
      id: 'pt_spoof_1',
      rawText: '明天帶課本',
      createdByUserId: 'U_DANA_004',
      tasks: [
        {
          date: '2026-09-01',
          week: 1,
          day_of_week: 2,
          day_name: '星期二',
          period: 2,
          period_name: '第二節',
          subject: '國文',
          slot_key: '2-2',
          category: 'bring',
          category_tag: '[帶]',
          content: '帶課本',
          text: '帶課本',
        },
      ],
    });

    const privateEndpoints = [
      ['GET', '/api/todos'],
      ['GET', '/api/duties/today'],
      ['GET', '/api/duties/next'],
      ['GET', '/api/leaderboard'],
      ['GET', '/api/pending-task/pt_spoof_1'],
      ['POST', '/api/confirm-pending-task', { taskId: 'pt_spoof_1' }],
      ['POST', '/api/cancel-pending-task', { taskId: 'pt_spoof_1' }],
    ];
    for (const [method, path, body] of privateEndpoints) {
      const res = await app.fetch(
        new Request(`https://morrow.test${path}`, {
          method,
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        }),
        env
      );
      assert.equal(res.status, 401, `Anonymous ${method} ${path} must return 401`);
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
      const text = await res.text();
      assert.ok(!text.includes('displayName'), `${path} must not leak names`);
      assert.ok(!text.includes('seatNumber'), `${path} must not leak seat numbers`);
    }

    // A forged Bearer token is rejected too.
    const forgedRes = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        headers: { Authorization: `Bearer ${student.token.slice(0, -4)}xxxx` },
      }),
      env
    );
    assert.equal(forgedRes.status, 401);

    // Authenticated classmate can read the protected endpoints.
    const todosRes = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(todosRes.status, 200);
    const dutiesRes = await app.fetch(
      new Request('https://morrow.test/api/duties/today', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(dutiesRes.status, 200);

    // Confirming a pending task takes identity from the session, never the request body.
    const confirmRes = await app.fetch(
      new Request('https://morrow.test/api/confirm-pending-task', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          taskId: 'pt_spoof_1',
          author: { userId: 'U_SPOOFED', displayName: 'Spoofer', seatNumber: 45 },
        }),
      }),
      env
    );
    assert.equal(confirmRes.status, 200);
    const confirmJson = await confirmRes.json();
    assert.equal(confirmJson.author, 'Dana');
    assert.equal(confirmJson.seatNumber, 9);

    const afterRes = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    const afterJson = await afterRes.json();
    const items = Object.values(afterJson.data).flat();
    assert.equal(items.length, 1);
    assert.equal(items[0].author.userId, 'U_DANA_004');
    assert.equal(items[0].author.displayName, 'Dana');
    assert.equal(items[0].author.seatNumber, 9);

    // Public non-personal endpoints stay reachable without login; schedules requires login too.
    const anonSchedulesRes = await app.fetch(
      new Request('https://morrow.test/api/schedules'),
      env
    );
    assert.equal(anonSchedulesRes.status, 401);
    assert.equal(anonSchedulesRes.headers.get('Cache-Control'), 'no-store');

    const schedulesRes = await app.fetch(
      new Request('https://morrow.test/api/schedules', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(schedulesRes.status, 200);
    assert.equal(schedulesRes.headers.get('Cache-Control'), 'no-store');
  });

  it('returns secondary-bot status reading non-secret D1 flag without leaking secrets', async () => {
    db.tables.settings.set('secondary_bot_enabled', '1');
    const admin = await createSession(env, {
      userId: 'admin_sec_1',
      displayName: 'Admin',
      isAdmin: true,
    });

    const res = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    SecondaryBotStatusResponseSchema.parse(json);
    assert.equal(json.data.enabled, true);
    assert.equal(json.data.connected, false);
    assert.equal(json.data.status, 'not_configured');
    assert.equal(json.data.bridgeUrlConfigured, false);
    assert.equal(json.data.tokenConfigured, false);
  });

  it('throttles users.last_seen writes to at most once per hour', async () => {
    const t0 = Date.parse('2026-09-01T01:00:00.000Z');
    await recordUser(env, {
      userId: 'U_THROTTLE_1',
      displayName: 'ThrottleUser',
      seatNumber: 5,
      nowMs: t0,
    });

    db.resetCounters();
    // 15 minutes later -> must NOT write to D1
    const touchedEarly = await touchUserLastSeen(env, 'U_THROTTLE_1', t0 + 15 * 60_000);
    assert.equal(touchedEarly, false);
    assert.equal(db.writes, 0);

    // 61 minutes later -> writes once
    const touchedAfterHour = await touchUserLastSeen(env, 'U_THROTTLE_1', t0 + 61 * 60_000);
    assert.equal(touchedAfterHour, true);
    assert.equal(db.writes, 1);
  });

  it('guarantees 0 D1 reads/writes on Cron holidays/weekends and idempotent weekday dispatch', async () => {
    // 2026-09-25 18:00 Asia/Taipei (Mid-Autumn Festival) = 2026-09-25T10:00:00Z
    db.resetCounters();
    const holidayRun = await runScheduledCron(env, Date.parse('2026-09-25T10:00:00.000Z'));
    assert.equal(holidayRun.skipped, true);
    assert.equal(holidayRun.reason, 'holiday');
    assert.equal(db.reads, 0);
    assert.equal(db.writes, 0);

    // 2026-09-26 18:00 Asia/Taipei (Saturday) = 2026-09-26T10:00:00Z
    db.resetCounters();
    const weekendRun = await runScheduledCron(env, Date.parse('2026-09-26T10:00:00.000Z'));
    assert.equal(weekendRun.skipped, true);
    assert.equal(weekendRun.reason, 'weekend');
    assert.equal(db.reads, 0);
    assert.equal(db.writes, 0);

    // Weekday school day 2026-09-24 18:00 Asia/Taipei = 2026-09-24T10:00:00Z
    db.tables.settings.set('line_group_id', 'C_CLASS_GROUP_01');
    db.tables.settings.set('remind_time', '18:00');
    let linePushCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('api.line.me/v2/bot/message/push')) {
        linePushCalls += 1;
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          daily: {
            time: ['2026-09-29'],
            weather_code: [1],
            temperature_2m_max: [28],
            temperature_2m_min: [22],
            precipitation_probability_max: [10],
          },
        }),
        { status: 200 }
      );
    };

    const firstWeekdayRun = await runScheduledCron(env, Date.parse('2026-09-24T10:00:00.000Z'));
    assert.equal(firstWeekdayRun.skipped, false);
    assert.equal(firstWeekdayRun.dailyPushSent, true);
    assert.equal(linePushCalls, 1);

    // Re-running within the same 15-minute window is idempotent (no duplicate push)
    const secondWeekdayRun = await runScheduledCron(env, Date.parse('2026-09-24T10:05:00.000Z'));
    assert.equal(secondWeekdayRun.dailyPushSent, false);
    assert.equal(linePushCalls, 1);
  });

  it('advances an order seat reminder and records failure when scheduled LINE push is rate-limited', async () => {
    const created = await createSeatReminder(env, {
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
      // Previous rotation state (1,2 assigned on the prior school day).
      current_state: {
        last_seat: 2,
        last_assigned: [1, 2],
        last_assigned_date: '2026-09-22',
        last_assigned_at: '2026-09-22T00:00:00.000Z',
      },
    });

    let pushCalls = 0;
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes('api.line.me/v2/bot/message/push'));
      pushCalls += 1;
      return new Response(
        JSON.stringify({ message: 'You have reached your monthly limit.' }),
        { status: 429 }
      );
    };

    // 2026-09-22T23:30:00Z = Wednesday 2026-09-23 07:30 Asia/Taipei
    const run = await runScheduledCron(env, Date.parse('2026-09-22T23:30:00.000Z'));
    assert.equal(run.skipped, false);
    assert.equal(run.seatRemindersDispatched, 1);
    assert.equal(pushCalls, 1);

    const after = await getSeatReminderById(env, created.id, '2026-09-23');
    assert.deepEqual(after?.current_state.last_assigned, [3, 4]);
    assert.equal(after?.current_state.last_assigned_date, '2026-09-23');
    assert.equal(after?.next_seat, 5);
    assert.equal(db.tables.line_push_logs.at(-1)?.status, 'failed');

    // Same-day idempotency: rerunning the window does not advance or push again.
    const rerun = await runScheduledCron(env, Date.parse('2026-09-22T23:35:00.000Z'));
    assert.equal(rerun.seatRemindersDispatched, 0);
    assert.equal(pushCalls, 1);
    const still = await getSeatReminderById(env, created.id, '2026-09-23');
    assert.deepEqual(still?.current_state.last_assigned, [3, 4]);
  });

  it('manual seat reminder trigger reports push failure while keeping the advanced rota', async () => {
    const created = await createSeatReminder(env, {
      title: '值日生',
      content: '',
      mode: 'order',
      count_per_time: 1,
      seat_min: 1,
      seat_max: 5,
      exclude_seats: '',
      schedule_time: '07:30',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
      next_seat: 3,
    });
    const admin = await createSession(env, {
      userId: 'admin_duty_1',
      displayName: '管理員',
      isAdmin: true,
    });
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: 'You have reached your monthly limit.' }), {
        status: 429,
      });

    const res = await app.fetch(
      new Request(`https://morrow.test/api/seat-reminders/${created.id}/trigger`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sendLine: true }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.data.pushSent, false);
    assert.equal(json.data.pushError, null);
    assert.equal(JSON.stringify(json).includes('429'), false);
    assert.equal(JSON.stringify(json).includes('monthly limit'), false);
    assert.match(json.message, /已排定號碼/);
    assert.match(json.message, /LINE 推播失敗/);
    // Push error details stay server-side; the client message is generic.
    assert.match(json.message, /請稍後再試/);
    assert.equal(json.message.includes('429'), false);
    assert.equal(json.message.includes('monthly limit'), false);

    const after = await getSeatReminderById(env, created.id);
    assert.deepEqual(after?.current_state.last_assigned, [3]);
    assert.equal(after?.next_seat, 4);
  });

  it('protects others todos from non-admin bulk overwrite/delete while allowing own edits and admin replace', async () => {
    const alice = await createClassStudent({
      userId: 'U_TODO_ALICE_001',
      displayName: 'AliceTodo',
      seatNumber: 11,
    });
    const bob = await createClassStudent({
      userId: 'U_TODO_BOB_002',
      displayName: 'BobTodo',
      seatNumber: 12,
    });
    const admin = await createSession(env, {
      userId: 'admin_todo_003',
      displayName: 'AdminTodo',
      isAdmin: true,
    });

    const postTodos = (token, todos, query = '') =>
      app.fetch(
        new Request(`https://morrow.test/api/todos${query}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ todos }),
        }),
        env
      );
    const readStoredTodos = () => JSON.parse(db.tables.todos.get('all'));

    const SLOT = 'w1_1-1';
    const aliceItem = {
      text: '[考試] 化學小考',
      category: 'exam',
      done: false,
      createdAt: '2026-09-01T01:00:00.000Z',
    };
    assert.equal((await postTodos(alice.token, { [SLOT]: [aliceItem] })).status, 200);
    let items = Object.values(readStoredTodos()).flat();
    assert.equal(items.length, 1);
    assert.equal(items[0].author.userId, 'U_TODO_ALICE_001');

    // Bob omits Alice's item and adds his own: Alice's item must survive.
    const bobItem = {
      text: '[作業] 數學習作',
      category: 'homework',
      done: false,
      createdAt: '2026-09-01T02:00:00.000Z',
    };
    assert.equal((await postTodos(bob.token, { [SLOT]: [bobItem] })).status, 200);
    items = Object.values(readStoredTodos()).flat();
    assert.equal(items.length, 2);
    const storedAlice = items.find((i) => i.createdAt === aliceItem.createdAt);
    const storedBob = items.find((i) => i.createdAt === bobItem.createdAt);
    assert.ok(storedAlice);
    assert.ok(storedBob);
    assert.equal(storedAlice.text, aliceItem.text);
    assert.equal(storedAlice.author.userId, 'U_TODO_ALICE_001');
    assert.equal(storedBob.author.userId, 'U_TODO_BOB_002');

    // Bob alters Alice's item (same createdAt) and tries to re-author it: rejected with 403 (F07).
    const tamperRes = await postTodos(bob.token, {
      [SLOT]: [
        {
          text: '被竄改的項目',
          category: 'exam',
          done: true,
          author: { userId: 'U_TODO_BOB_002', displayName: 'BobTodo' },
          createdAt: aliceItem.createdAt,
        },
        bobItem,
      ],
    });
    assert.equal(tamperRes.status, 403);
    assert.equal((await tamperRes.json()).code, 'FORBIDDEN');
    items = Object.values(readStoredTodos()).flat();
    assert.equal(items.length, 2);
    const afterTamperAlice = items.find((i) => i.createdAt === aliceItem.createdAt);
    assert.ok(afterTamperAlice);
    assert.equal(afterTamperAlice.text, aliceItem.text);
    assert.equal(afterTamperAlice.done, false);
    assert.equal(afterTamperAlice.author.userId, 'U_TODO_ALICE_001');

    // Alice can edit her own item while Bob's item remains intact.
    const editedAliceItem = { ...aliceItem, text: '[考試] 化學期末考', done: true };
    assert.equal(
      (await postTodos(alice.token, { [SLOT]: [editedAliceItem, bobItem] })).status,
      200
    );
    items = Object.values(readStoredTodos()).flat();
    const afterAliceEdit = items.find((i) => i.createdAt === aliceItem.createdAt);
    assert.equal(afterAliceEdit?.text, '[考試] 化學期末考');
    assert.equal(afterAliceEdit?.author.userId, 'U_TODO_ALICE_001');

    // Alice can delete her own item; Bob's item is preserved.
    assert.equal((await postTodos(alice.token, { [SLOT]: [bobItem] })).status, 200);
    items = Object.values(readStoredTodos()).flat();
    assert.equal(items.some((i) => i.createdAt === aliceItem.createdAt), false);
    assert.ok(items.some((i) => i.createdAt === bobItem.createdAt));

    // Bob adds another item and omits the original slot entirely: Alice's items survive.
    const aliceSecond = {
      text: '[考試] 英文小考',
      category: 'exam',
      done: false,
      createdAt: '2026-09-01T04:00:00.000Z',
    };
    assert.equal(
      (await postTodos(alice.token, { [SLOT]: [bobItem, aliceSecond] })).status,
      200
    );
    const bobSecond = {
      text: '[帶] 帶名牌',
      category: 'bring',
      done: false,
      createdAt: '2026-09-01T03:00:00.000Z',
    };
    assert.equal(
      (await postTodos(bob.token, { 'w1_1-2': [bobSecond] })).status,
      200
    );
    items = Object.values(readStoredTodos()).flat();
    assert.equal(items.length, 2);
    assert.ok(items.some((i) => i.createdAt === aliceSecond.createdAt));
    assert.ok(items.some((i) => i.createdAt === bobSecond.createdAt));

    // Admin full replace can delete Alice's item.
    const adminRes = await postTodos(admin.token, {
      'w1_1-2': [bobSecond],
    });
    assert.equal(adminRes.status, 200);
    items = Object.values(readStoredTodos()).flat();
    assert.equal(items.some((i) => i.author?.userId === 'U_TODO_ALICE_001'), false);
    assert.equal(items.length, 1);
    assert.equal(items[0].createdAt, bobSecond.createdAt);
  });

  it('preserves legacy author-less todos from non-admin bulk overwrite/delete', async () => {
    const student = await createClassStudent({
      userId: 'U_TODO_LEGACY_001',
      displayName: 'LegacyStudent',
      seatNumber: 14,
    });
    const legacyItem = {
      text: '舊資料項目',
      category: 'other',
      done: false,
      author: null,
      createdAt: '2026-08-01T00:00:00.000Z',
    };
    db.tables.todos.set('all', JSON.stringify({ legacy_slot: [legacyItem] }));

    const res = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          todos: {
            'w1_1-1': [
              {
                text: '新項目',
                category: 'other',
                done: false,
                createdAt: '2026-09-02T00:00:00.000Z',
              },
            ],
          },
        }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const stored = JSON.parse(db.tables.todos.get('all'));
    assert.deepEqual(stored.legacy_slot, [legacyItem]);
    assert.equal(stored['w1_1-1'].length, 1);
    assert.equal(stored['w1_1-1'][0].author.userId, 'U_TODO_LEGACY_001');
  });

  it('rejects prototype-named todo slot keys with 400 instead of 500', async () => {
    const student = await createClassStudent({
      userId: 'U_TODO_PROTO_001',
      displayName: 'ProtoStudent',
      seatNumber: 19,
    });
    const admin = await createSession(env, {
      userId: 'admin_todo_proto_002',
      displayName: 'ProtoAdmin',
      isAdmin: true,
    });

    // Seed an existing slot (authored by someone else) so the empty-store
    // shortcut cannot swallow the request and the slot survives later merges.
    const seedItem = {
      text: '[考試] 既有項目',
      category: 'exam',
      done: false,
      author: {
        userId: 'U_TODO_PROTO_OTHER',
        name: 'ProtoOther',
        displayName: 'ProtoOther',
        pictureUrl: '',
        seatNumber: 30,
      },
      createdAt: '2026-09-01T00:00:00.000Z',
    };
    db.tables.todos.set('all', JSON.stringify({ 'w1_1-1': [seedItem] }));

    const reservedKeys = [
      'constructor',
      '__proto__',
      'prototype',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'isPrototypeOf',
      'propertyIsEnumerable',
      'toLocaleString',
    ];
    for (const token of [student.token, admin.token]) {
      for (const key of reservedKeys) {
        const body = JSON.stringify({
          todos: {
            [key]: [
              {
                text: '惡意項目',
                category: 'other',
                done: false,
                createdAt: '2026-09-02T00:00:00.000Z',
              },
            ],
          },
        });
        const res = await app.fetch(
          new Request('https://morrow.test/api/todos', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body,
          }),
          env
        );
        assert.equal(res.status, 400, `slot key "${key}" must be rejected with 400`);
        const json = await res.json();
        assert.equal(json.success, false);
        assert.equal(json.code, 'VALIDATION_ERROR');
        assert.equal(json.error, '課堂事項的欄位格式錯誤');
      }
    }

    // Stored data is untouched by the rejected requests.
    assert.deepEqual(JSON.parse(db.tables.todos.get('all')), { 'w1_1-1': [seedItem] });

    // Normal slot keys keep working.
    const okRes = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          todos: {
            'w1_2-3': [
              {
                text: '[作業] 正常項目',
                category: 'homework',
                done: false,
                createdAt: '2026-09-03T00:00:00.000Z',
              },
            ],
          },
        }),
      }),
      env
    );
    assert.equal(okRes.status, 200);
    const stored = JSON.parse(db.tables.todos.get('all'));
    assert.equal(stored['w1_1-1'].length, 1);
    assert.equal(stored['w1_2-3'].length, 1);
    assert.equal(stored['w1_2-3'][0].author.userId, 'U_TODO_PROTO_001');
  });

  it('updates the caller own todo item when another item shares the same createdAt', async () => {
    const student = await createClassStudent({
      userId: 'U_TODO_AMB_001',
      displayName: 'AmbStudent',
      seatNumber: 20,
    });
    await createClassStudent({
      userId: 'U_TODO_AMB_002',
      displayName: 'AmbOther',
      seatNumber: 21,
    });
    const sharedCreatedAt = '2026-09-05T01:00:00.000Z';
    const otherItem = {
      text: '[考試] 別人的項目',
      category: 'exam',
      done: false,
      author: {
        userId: 'U_TODO_AMB_002',
        name: 'AmbOther',
        displayName: 'AmbOther',
        pictureUrl: '',
        seatNumber: 21,
      },
      createdAt: sharedCreatedAt,
    };
    const ownItem = {
      text: '[作業] 我的項目',
      category: 'homework',
      done: false,
      author: {
        userId: 'U_TODO_AMB_001',
        name: 'AmbStudent',
        displayName: 'AmbStudent',
        pictureUrl: '',
        seatNumber: 20,
      },
      createdAt: sharedCreatedAt,
    };
    // The other user's item is stored first so a naive first match would pick it.
    db.tables.todos.set('all', JSON.stringify({ 'w1_1-1': [otherItem, ownItem] }));

    const res = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          todos: {
            'w1_1-1': [
              {
                text: '[作業] 我改過的項目',
                category: 'homework',
                done: true,
                createdAt: sharedCreatedAt,
              },
            ],
          },
        }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const storedItems = JSON.parse(db.tables.todos.get('all'))['w1_1-1'];
    assert.equal(storedItems.length, 2);
    const storedOwn = storedItems.find((i) => i.author?.userId === 'U_TODO_AMB_001');
    const storedOther = storedItems.find((i) => i.author?.userId === 'U_TODO_AMB_002');
    assert.ok(storedOwn);
    assert.ok(storedOther);
    assert.equal(storedOwn.text, '[作業] 我改過的項目');
    assert.equal(storedOwn.done, true);
    assert.equal(storedOwn.createdAt, sharedCreatedAt);
    assert.equal(storedOther.text, otherItem.text);
    assert.equal(storedOther.done, false);
    assert.equal(storedOther.createdAt, sharedCreatedAt);
  });

  it('enforces pending-task ownership on get, confirm and cancel', async () => {
    const owner = await createClassStudent({
      userId: 'U_PT_OWNER_001',
      displayName: 'Owner',
      seatNumber: 7,
    });
    const other = await createClassStudent({
      userId: 'U_PT_OTHER_002',
      displayName: 'Other',
      seatNumber: 8,
    });
    const admin = await createSession(env, {
      userId: 'admin_pt_003',
      displayName: 'Admin',
      isAdmin: true,
    });

    await createPendingTask(env, {
      id: 'pt_owner_only_1',
      rawText: '明天帶課本',
      createdByUserId: 'U_PT_OWNER_001',
      tasks: [
        {
          date: '2026-09-01',
          week: 1,
          day_of_week: 2,
          day_name: '星期二',
          period: 2,
          period_name: '第二節',
          subject: '國文',
          slot_key: '2-2',
          category: 'bring',
          category_tag: '[帶]',
          content: '帶課本',
          text: '帶課本',
        },
      ],
    });

    const otherGet = await app.fetch(
      new Request('https://morrow.test/api/pending-task/pt_owner_only_1', {
        headers: { Authorization: `Bearer ${other.token}` },
      }),
      env
    );
    assert.equal(otherGet.status, 404);

    const otherConfirm = await app.fetch(
      new Request('https://morrow.test/api/confirm-pending-task', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${other.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 'pt_owner_only_1' }),
      }),
      env
    );
    assert.equal(otherConfirm.status, 404);

    const otherCancel = await app.fetch(
      new Request('https://morrow.test/api/cancel-pending-task', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${other.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 'pt_owner_only_1' }),
      }),
      env
    );
    assert.equal(otherCancel.status, 404);

    // Another user's attempts must not mutate or delete the pending task.
    assert.equal(db.tables.pending_tasks.has('pt_owner_only_1'), true);
    assert.equal(db.tables.todos.get('all'), '{}');

    // Owner can read it and admins can inspect it.
    const ownerGet = await app.fetch(
      new Request('https://morrow.test/api/pending-task/pt_owner_only_1', {
        headers: { Authorization: `Bearer ${owner.token}` },
      }),
      env
    );
    assert.equal(ownerGet.status, 200);
    const ownerJson = await ownerGet.json();
    assert.equal(ownerJson.data.createdByUserId, 'U_PT_OWNER_001');

    const adminGet = await app.fetch(
      new Request('https://morrow.test/api/pending-task/pt_owner_only_1', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(adminGet.status, 200);

    // Owner can cancel their own task.
    const ownerCancel = await app.fetch(
      new Request('https://morrow.test/api/cancel-pending-task', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 'pt_owner_only_1' }),
      }),
      env
    );
    assert.equal(ownerCancel.status, 200);
    assert.equal(db.tables.pending_tasks.has('pt_owner_only_1'), false);
  });

  it('persists webhook event replay protection and rejects oversized payloads', async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const signedWebhook = (events) => {
      const body = JSON.stringify({ events });
      const signature = crypto
        .createHmac('sha256', env.LINE_CHANNEL_SECRET)
        .update(body)
        .digest('base64');
      return new Request('https://morrow.test/api/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-line-signature': signature,
        },
        body,
      });
    };

    const firstRes = await app.fetch(
      signedWebhook([
        {
          webhookEventId: 'evt_replay_001',
          type: 'memberJoined',
          source: { type: 'group', groupId: CLASS_GROUP },
          joined: { members: [{ type: 'user', userId: 'U_REPLAY_1' }] },
        },
      ]),
      env
    );
    assert.equal(firstRes.status, 200);
    assert.equal(db.tables.line_group_members.has(`${CLASS_GROUP}\u0000U_REPLAY_1`), true);

    // Same webhookEventId with a different payload is ignored.
    const duplicateRes = await app.fetch(
      signedWebhook([
        {
          webhookEventId: 'evt_replay_001',
          type: 'memberJoined',
          source: { type: 'group', groupId: CLASS_GROUP },
          joined: { members: [{ type: 'user', userId: 'U_REPLAY_2' }] },
        },
      ]),
      env
    );
    assert.equal(duplicateRes.status, 200);
    assert.equal(db.tables.webhook_events.size, 1);
    assert.equal(
      db.tables.line_group_members.has(`${CLASS_GROUP}\u0000U_REPLAY_2`),
      false
    );

    // A fresh event id is processed normally.
    const freshRes = await app.fetch(
      signedWebhook([
        {
          webhookEventId: 'evt_replay_002',
          type: 'memberJoined',
          source: { type: 'group', groupId: CLASS_GROUP },
          joined: { members: [{ type: 'user', userId: 'U_REPLAY_2' }] },
        },
      ]),
      env
    );
    assert.equal(freshRes.status, 200);
    assert.equal(db.tables.webhook_events.size, 2);
    assert.equal(db.tables.line_group_members.has(`${CLASS_GROUP}\u0000U_REPLAY_2`), true);

    // Oversized Content-Length is rejected with 413 before reading the body.
    const largeHeaderRes = await app.fetch(
      new Request('https://morrow.test/api/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'content-length': String(1_048_576 + 1),
          'x-line-signature': 'ignored',
        },
        body: '{}',
      }),
      env
    );
    assert.equal(largeHeaderRes.status, 413);
    assert.equal((await largeHeaderRes.json()).code, 'PAYLOAD_TOO_LARGE');

    // Streaming body over the 1 MiB limit is also rejected with 413.
    const largeBodyRes = await app.fetch(
      new Request('https://morrow.test/api/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-line-signature': 'ignored',
        },
        body: 'x'.repeat(1_048_576 + 1),
      }),
      env
    );
    assert.equal(largeBodyRes.status, 413);
    assert.equal((await largeBodyRes.json()).code, 'PAYLOAD_TOO_LARGE');
  });

  it('records admin audit logs, sets no-store on admin GETs, and enforces env-locked bridge URL', async () => {
    const admin = await createSession(env, {
      userId: 'admin_audit_001',
      displayName: 'AdminAudit',
      isAdmin: true,
    });
    await createClassStudent({
      userId: 'U_STUDENT_AUDIT_002',
      displayName: 'StudentAudit',
      seatNumber: 21,
    });

    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href.includes('api.line.me/v2/bot/message/quota/consumption')) {
        return new Response(JSON.stringify({ totalUsage: 10 }), { status: 200 });
      }
      if (href.includes('api.line.me/v2/bot/message/quota')) {
        return new Response(JSON.stringify({ type: 'limited', value: 1000 }), { status: 200 });
      }
      if (href.includes('api.line.me')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          daily: {
            time: ['2026-09-29'],
            weather_code: [1],
            temperature_2m_max: [28],
            temperature_2m_min: [22],
            precipitation_probability_max: [10],
          },
        }),
        { status: 200 }
      );
    };

    const adminHeaders = {
      Authorization: `Bearer ${admin.token}`,
      'Content-Type': 'application/json',
    };

    // Settings update is audited with key names only (never values).
    const settingsRes = await app.fetch(
      new Request('https://morrow.test/api/settings', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ weather_location: '新北市', remind_time: '19:30' }),
      }),
      env
    );
    assert.equal(settingsRes.status, 200);
    const settingsAudit = db.tables.audit_logs.find((l) => l.action === 'settings_update');
    assert.ok(settingsAudit);
    assert.equal(settingsAudit.actor_user_id, 'admin_audit_001');
    assert.equal(settingsAudit.target, 'settings');
    const settingsDetail = JSON.parse(settingsAudit.detail);
    assert.deepEqual([...settingsDetail.keys].sort(), ['remind_time', 'weather_location']);
    assert.equal(settingsAudit.detail.includes('新北市'), false);
    assert.equal(settingsAudit.detail.includes('19:30'), false);

    // Contract validation rejects non-https site_url.
    const badSiteRes = await app.fetch(
      new Request('https://morrow.test/api/settings', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ site_url: 'http://insecure.example.test' }),
      }),
      env
    );
    assert.equal(badSiteRes.status, 400);
    assert.equal((await badSiteRes.json()).code, 'VALIDATION_ERROR');

    // Env-locked bridge URL cannot be changed via the settings API.
    const lockedEnv = makeEnv(db, { SECONDARY_BOT_URL: 'https://env-bridge.example.test' });
    const auditCountBeforeLock = db.tables.audit_logs.length;
    const lockedRes = await app.fetch(
      new Request('https://morrow.test/api/settings', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ secondary_bot_url: 'https://new-bridge.example.test' }),
      }),
      lockedEnv
    );
    assert.equal(lockedRes.status, 400);
    assert.equal((await lockedRes.json()).code, 'BRIDGE_URL_ENV_LOCKED');
    assert.equal(db.tables.settings.get('secondary_bot_url'), '');
    assert.equal(db.tables.audit_logs.length, auditCountBeforeLock);

    // User admin toggle & delete are audited.
    const toggleRes = await app.fetch(
      new Request('https://morrow.test/api/users/U_STUDENT_AUDIT_002/admin', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ isAdmin: true }),
      }),
      env
    );
    assert.equal(toggleRes.status, 200);
    const toggleAudit = db.tables.audit_logs.find((l) => l.action === 'set_user_admin');
    assert.ok(toggleAudit);
    assert.equal(toggleAudit.target, 'U_STUDENT_AUDIT_002');
    assert.deepEqual(JSON.parse(toggleAudit.detail), { isAdmin: true });

    const deleteRes = await app.fetch(
      new Request('https://morrow.test/api/users/U_STUDENT_AUDIT_002', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(deleteRes.status, 200);
    const deleteAudit = db.tables.audit_logs.find((l) => l.action === 'delete_user');
    assert.ok(deleteAudit);
    assert.equal(deleteAudit.target, 'U_STUDENT_AUDIT_002');

    // Reminder send is audited with requested target info.
    const sendRes = await app.fetch(
      new Request('https://morrow.test/api/reminder/send', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ date: '2026-09-29', targetGroupId: 'C_MAIN_GROUP' }),
      }),
      env
    );
    assert.equal(sendRes.status, 200);
    const sendAudit = db.tables.audit_logs.find((l) => l.action === 'reminder_send');
    assert.ok(sendAudit);
    assert.equal(sendAudit.target, '2026-09-29');
    assert.deepEqual(JSON.parse(sendAudit.detail), {
      targetGroupId: 'C_MAIN_GROUP',
      via: 'official',
    });

    // Admin GET endpoints are not cacheable.
    for (const path of [
      '/api/settings',
      '/api/users',
      '/api/groups',
      '/api/line-quota',
      '/api/reminder/preview',
      '/api/seat-reminders',
    ]) {
      const res = await app.fetch(
        new Request(`https://morrow.test${path}`, {
          headers: { Authorization: `Bearer ${admin.token}` },
        }),
        env
      );
      assert.equal(res.status, 200, `GET ${path} should succeed`);
      assert.equal(res.headers.get('Cache-Control'), 'no-store', `GET ${path} must be no-store`);
    }
  });

  it('audits admin user profile updates and LINE group selection', async () => {
    const admin = await createSession(env, {
      userId: 'admin_audit_profile_001',
      displayName: 'AdminProfile',
      isAdmin: true,
    });
    await createClassStudent({
      userId: 'U_PROFILE_TARGET_002',
      displayName: 'TargetStudent',
      seatNumber: 21,
    });
    const adminHeaders = {
      Authorization: `Bearer ${admin.token}`,
      'Content-Type': 'application/json',
    };

    const updateRes = await app.fetch(
      new Request('https://morrow.test/api/users/U_PROFILE_TARGET_002', {
        method: 'PUT',
        headers: adminHeaders,
        body: JSON.stringify({ displayName: 'UpdatedStudent', seatNumber: 33 }),
      }),
      env
    );
    assert.equal(updateRes.status, 200);
    const updateAudit = db.tables.audit_logs.find((l) => l.action === 'update_user');
    assert.ok(updateAudit);
    assert.equal(updateAudit.actor_user_id, 'admin_audit_profile_001');
    assert.equal(updateAudit.target, 'U_PROFILE_TARGET_002');
    assert.deepEqual([...JSON.parse(updateAudit.detail).fields].sort(), [
      'displayName',
      'seatNumber',
    ]);
    assert.equal(updateAudit.detail.includes('UpdatedStudent'), false);
    assert.equal(db.tables.users.get('U_PROFILE_TARGET_002')?.display_name, 'UpdatedStudent');

    const selectRes = await app.fetch(
      new Request('https://morrow.test/api/groups/select', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ groupId: 'C_SELECTED_GROUP' }),
      }),
      env
    );
    assert.equal(selectRes.status, 200);
    assert.equal(db.tables.settings.get('line_group_id'), 'C_SELECTED_GROUP');
    const selectAudit = db.tables.audit_logs.find((l) => l.action === 'select_group');
    assert.ok(selectAudit);
    assert.equal(selectAudit.actor_user_id, 'admin_audit_profile_001');
    assert.equal(selectAudit.target, 'C_SELECTED_GROUP');
    assert.deepEqual(JSON.parse(selectAudit.detail), { groupId: 'C_SELECTED_GROUP' });

    // Secret-like JSON keys (apiToken, adminKey, ...) and Bearer text are redacted.
    await recordAuditLog(env, {
      actorUserId: 'admin_audit_profile_001',
      action: 'redaction_probe',
      target: 'probe',
      detail: {
        apiToken: 'super-secret-value',
        nested: { adminKey: 'nested-key-value' },
        note: 'Bearer abc.def.ghi',
      },
    });
    const probeAudit = db.tables.audit_logs.find((l) => l.action === 'redaction_probe');
    assert.ok(probeAudit);
    assert.equal(probeAudit.detail.includes('super-secret-value'), false);
    assert.equal(probeAudit.detail.includes('nested-key-value'), false);
    assert.equal(probeAudit.detail.includes('abc.def.ghi'), false);
    assert.match(probeAudit.detail, /\[redacted\]/);
  });

  it('returns generic AI parse errors without leaking upstream or config details', async () => {
    const student = await createClassStudent({
      userId: 'U_AI_ERR_001',
      displayName: 'AiStudent',
      seatNumber: 13,
    });
    const envWithoutGemini = makeEnv(db, { GEMINI_API_KEY: '' });

    const res = await app.fetch(
      new Request('https://morrow.test/api/ai/parse', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: '明天帶課本' }),
      }),
      envWithoutGemini
    );
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.code, 'MISSING_GEMINI_CONFIG');
    assert.equal(json.error, 'AI 解析服務暫時無法使用，請稍後再試');
    assert.equal(JSON.stringify(json).includes('GEMINI_API_KEY'), false);

    const badAttachmentRes = await app.fetch(
      new Request('https://morrow.test/api/ai/parse', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${student.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: '明天帶課本',
          attachments: [{ mimeType: 'image/png', data: '!!!not-base64!!!' }],
        }),
      }),
      env
    );
    assert.equal(badAttachmentRes.status, 400);
    const badAttachmentJson = await badAttachmentRes.json();
    assert.equal(badAttachmentJson.code, 'INVALID_ATTACHMENT');
    assert.equal(badAttachmentJson.error, '附件格式或大小不符，請確認後重新上傳');
  });

  it('ignores prototype-named todo keys from tampered storage', async () => {
    const student = await createClassStudent({
      userId: 'U_TODO_TAMPER_001',
      displayName: 'TamperStudent',
      seatNumber: 22,
    });
    const normal = {
      text: '正常項目',
      category: 'other',
      done: false,
      createdAt: '2026-09-03T00:00:00.000Z',
      author: { userId: 'U_TODO_TAMPER_001', displayName: 'TamperStudent' },
    };
    db.tables.todos.set(
      'all',
      `{"__proto__":[{"text":"夾帶"}],"constructor":[{"text":"夾帶2"}],"w1_1-1":${JSON.stringify([normal])}}`
    );
    const res = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.deepEqual(Object.keys(json.data), ['w1_1-1']);
    assert.equal(json.data['w1_1-1'].length, 1);
    assert.equal(json.data['w1_1-1'][0].text, '正常項目');
  });

  it('restricts @Mo todo deletions to owned items for non-admins and keeps admin override', async () => {
    const makeItem = (text, userId, createdAt) => ({
      text,
      category: 'other',
      done: false,
      createdAt,
      author: userId ? { userId, displayName: userId } : null,
    });
    const parsed = (overrides = {}) => ({
      success: true,
      action: 'delete',
      summary: '刪除',
      tasks: [],
      matched_ids: [],
      delete_criteria: {
        week_num: null,
        day_of_week: null,
        period: null,
        subject: null,
        category: null,
        keywords: [],
      },
      ...overrides,
    });

    // matched_ids pointing at another member's item are ignored for non-admins.
    const victim = makeItem('受害者的秘密事項', 'U_VICTIM_DEL', '2026-09-10T00:00:00.000Z');
    const own = makeItem('攻擊者自己的事項', 'U_ATTACKER_DEL', '2026-09-10T01:00:00.000Z');
    const store = { 'w1_1-1': [victim, own] };
    await saveAllTodos(env, store);
    const denied = await deleteTasksFromTodos(
      env,
      parsed({ matched_ids: ['w1_1-1_0'] }),
      store,
      { requesterUserId: 'U_ATTACKER_DEL', isAdmin: false }
    );
    assert.equal(denied.deletedCount, 0);
    assert.equal(denied.error, undefined);
    const afterDenied = await getAllTodos(env);
    assert.equal(afterDenied['w1_1-1'].length, 2);

    // Missing identity fails closed.
    const anonymous = await deleteTasksFromTodos(
      env,
      parsed({ matched_ids: ['w1_1-1_0'] }),
      store
    );
    assert.equal(anonymous.deletedCount, 0);
    assert.equal((await getAllTodos(env))['w1_1-1'].length, 2);

    // Criteria matching only removes the requester's own items; identical text
    // owned by another member in another slot is never deleted by text equality.
    // Slot format is w<week>_<period>-<day_of_week>: w1_2-1 is period 2, day 1.
    const victimSame = makeItem('共同文字 秘密', 'U_VICTIM_DEL', '2026-09-10T02:00:00.000Z');
    const ownSame = makeItem('共同文字 秘密', 'U_ATTACKER_DEL', '2026-09-10T03:00:00.000Z');
    const ownExtra = makeItem('共同文字 秘密 自己的', 'U_ATTACKER_DEL', '2026-09-10T04:00:00.000Z');
    const criteriaStore = {
      'w1_1-1': [victimSame],
      'w1_2-1': [ownSame, ownExtra],
    };
    await saveAllTodos(env, criteriaStore);
    const criteriaResult = await deleteTasksFromTodos(
      env,
      parsed({
        matched_ids: [],
        delete_criteria: {
          week_num: 1,
          day_of_week: 1,
          period: null,
          subject: null,
          category: null,
          keywords: ['共同文字'],
        },
      }),
      criteriaStore,
      { requesterUserId: 'U_ATTACKER_DEL', isAdmin: false }
    );
    assert.equal(criteriaResult.deletedCount, 2);
    const afterCriteria = await getAllTodos(env);
    assert.deepEqual(afterCriteria['w1_1-1'], [victimSame]);
    assert.equal(Object.hasOwn(afterCriteria, 'w1_2-1'), false);

    // Admin override can delete another member's matched item.
    const adminStore = { 'w1_1-1': [victim, own] };
    await saveAllTodos(env, adminStore);
    const adminResult = await deleteTasksFromTodos(
      env,
      parsed({ matched_ids: ['w1_1-1_0'] }),
      adminStore,
      { requesterUserId: 'U_ADMIN_DEL', isAdmin: true }
    );
    assert.equal(adminResult.deletedCount, 1);
    assert.deepEqual((await getAllTodos(env))['w1_1-1'], [own]);

    // Blanket guard still applies to matched targets.
    const many = Array.from({ length: 6 }, (_, i) =>
      makeItem(`自己的事項 ${i}`, 'U_ATTACKER_DEL', `2026-09-11T0${i}:00:00.000Z`)
    );
    const guardStore = { 'w1_1-1': many };
    await saveAllTodos(env, guardStore);
    const guardResult = await deleteTasksFromTodos(
      env,
      parsed({ matched_ids: many.map((_, i) => `w1_1-1_${i}`) }),
      guardStore,
      { requesterUserId: 'U_ATTACKER_DEL', isAdmin: false }
    );
    assert.equal(guardResult.deletedCount, 0);
    assert.match(guardResult.error, /防護/);
    assert.equal((await getAllTodos(env))['w1_1-1'].length, 6);
  });

  it('enforces @Mo deletion ownership using the LINE webhook sender identity', async () => {
    const victim = {
      text: '被刪的受害者事項',
      category: 'exam',
      done: false,
      createdAt: '2026-09-12T00:00:00.000Z',
      author: { userId: 'U_LINE_VICTIM_001', displayName: 'Victim' },
    };
    const attacker = {
      text: '攻擊者自己的事項',
      category: 'homework',
      done: false,
      createdAt: '2026-09-12T01:00:00.000Z',
      author: { userId: 'U_LINE_ATTACKER_001', displayName: 'Attacker' },
    };
    db.tables.todos.set('all', JSON.stringify({ 'w1_1-1': [victim, attacker] }));

    const geminiPayload = {
      action: 'delete',
      summary: '刪除課堂事項',
      matched_ids: ['w1_1-1_0', 'w1_1-1_1'],
    };
    const lineReplies = [];
    globalThis.fetch = async (url, init) => {
      const href = String(url);
      if (href.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(geminiPayload) }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (href.includes('api.line.me/v2/bot/message/reply')) {
        lineReplies.push(JSON.parse(init.body));
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const body = JSON.stringify({
      events: [
        {
          webhookEventId: 'evt_ai_delete_owner_001',
          type: 'message',
          replyToken: 'reply_ai_delete_owner_001',
          source: { type: 'group', groupId: CLASS_GROUP, userId: 'U_LINE_ATTACKER_001' },
          message: { type: 'text', id: 'msg_ai_delete_001', text: '@Mo 幫我刪除事項' },
        },
      ],
    });
    const signature = crypto
      .createHmac('sha256', env.LINE_CHANNEL_SECRET)
      .update(body)
      .digest('base64');
    const res = await app.fetch(
      new Request('https://morrow.test/api/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-line-signature': signature },
        body,
      }),
      env
    );
    assert.equal(res.status, 200);

    const stored = JSON.parse(db.tables.todos.get('all'));
    assert.equal(stored['w1_1-1'].length, 1);
    assert.equal(stored['w1_1-1'][0].author.userId, 'U_LINE_VICTIM_001');
    assert.equal(lineReplies.length, 1);
  });

  it('lets admins delete other members items via @Mo webhook', async () => {
    db.tables.settings.set('line_group_id', 'C_TEST_GROUP_ADMIN_DEL');
    invalidateSettingsCache();
    const adminEnv = makeEnv(db, { ADMIN_USER_IDS: 'U_LINE_ADMIN_DEL_001' });
    const victim = {
      text: '受害者事項',
      category: 'exam',
      done: false,
      createdAt: '2026-09-13T00:00:00.000Z',
      author: { userId: 'U_LINE_VICTIM_DEL_002', displayName: 'Victim' },
    };
    db.tables.todos.set('all', JSON.stringify({ 'w1_1-1': [victim] }));

    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href.includes('generativelanguage.googleapis.com')) {
        const geminiPayload = {
          action: 'delete',
          summary: '刪除課堂事項',
          matched_ids: ['w1_1-1_0'],
        };
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(geminiPayload) }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const body = JSON.stringify({
      events: [
        {
          webhookEventId: 'evt_ai_delete_admin_001',
          type: 'message',
          replyToken: 'reply_ai_delete_admin_001',
          source: {
            type: 'group',
            groupId: 'C_TEST_GROUP_ADMIN_DEL',
            userId: 'U_LINE_ADMIN_DEL_001',
          },
          message: { type: 'text', id: 'msg_ai_delete_002', text: '@Mo 刪除事項' },
        },
      ],
    });
    const signature = crypto
      .createHmac('sha256', adminEnv.LINE_CHANNEL_SECRET)
      .update(body)
      .digest('base64');
    const res = await app.fetch(
      new Request('https://morrow.test/api/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-line-signature': signature },
        body,
      }),
      adminEnv
    );
    assert.equal(res.status, 200);

    const stored = JSON.parse(db.tables.todos.get('all'));
    assert.equal(Object.hasOwn(stored, 'w1_1-1'), false);
  });

  it('applies migration 0009 cleanly and counts 1st-of-month pushes accurately in real SQLite', async () => {
    const sqliteDb = createSqliteD1();
    const sqliteEnv = makeEnv(sqliteDb);

    // Verify both additive performance indexes from 0009_performance_indexes.sql exist.
    const indexNames = sqliteDb.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((r) => r.name);
    assert.ok(indexNames.includes('idx_presentation_submissions_user_id'));
    assert.ok(indexNames.includes('idx_contributions_user_created_id'));

    // Insert SQLite CURRENT_TIMESTAMP-formatted rows ("YYYY-MM-DD HH:MM:SS" UTC).
    const insertLog = sqliteDb.sqlite.prepare(
      'INSERT INTO line_push_logs (target_id, message_type, status, created_at) VALUES (?, ?, ?, ?)'
    );
    // 2026-09-30 23:59:59+08:00 -> 2026-09-30 15:59:59 UTC (previous month in Taipei)
    insertLog.run('C_CLASS', 'push', 'success', '2026-09-30 15:59:59');
    // 2026-10-01 00:00:01+08:00 -> 2026-09-30 16:00:01 UTC (1st of Oct in Taipei!)
    insertLog.run('C_CLASS', 'push', 'success', '2026-09-30 16:00:01');
    // 2026-10-01 18:00:00+08:00 -> 2026-10-01 10:00:00 UTC (1st of Oct with space separator!)
    insertLog.run('C_CLASS', 'push', 'success', '2026-10-01 10:00:00');
    // Failed push on 1st of Oct must not be counted.
    insertLog.run('C_CLASS', 'push', 'failed', '2026-10-01 11:00:00');
    // Mid-month push
    insertLog.run('C_CLASS', 'push', 'success', '2026-10-15 10:00:00');

    const count = await getMonthlyPushCount(sqliteEnv, new Date('2026-10-20T04:00:00.000Z'));
    assert.equal(count, 3);
  });

  it('sets last_daily_schedule_date on /課表 ONLY inside the configured class group and skips dead last_detected_group_id', async () => {
    db.tables.settings.set('line_group_id', 'C_CLASS_OFFICIAL');
    invalidateSettingsCache();

    let summaryCalls = 0;
    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href.includes('/summary')) {
        summaryCalls += 1;
        return new Response(JSON.stringify({ groupName: '高二10班' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const sendWebhook = async (event) => {
      const body = JSON.stringify({ events: [event] });
      const sig = crypto
        .createHmac('sha256', env.LINE_CHANNEL_SECRET)
        .update(body)
        .digest('base64');
      const res = await app.fetch(
        new Request('https://morrow.test/api/webhook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-line-signature': sig },
          body,
        }),
        env
      );
      assert.equal(res.status, 200);
    };

    // 1. /課表 in 1-on-1 DM must NOT set last_daily_schedule_date
    await sendWebhook({
      webhookEventId: 'evt_sched_dm_001',
      type: 'message',
      replyToken: 'reply_sched_dm_001',
      source: { type: 'user', userId: 'U_DM_STUDENT' },
      message: { type: 'text', text: '/課表' },
    });
    assert.equal(db.tables.settings.has('last_daily_schedule_date'), false);

    // 2. /課表 in an unrelated group must NOT set last_daily_schedule_date
    await sendWebhook({
      webhookEventId: 'evt_sched_other_001',
      type: 'message',
      replyToken: 'reply_sched_other_001',
      source: { type: 'group', groupId: 'C_OTHER_GROUP', userId: 'U_OTHER_STU' },
      message: { type: 'text', text: '/課表' },
    });
    assert.equal(db.tables.settings.has('last_daily_schedule_date'), false);
    // Dead setting key must never be written.
    assert.equal(db.tables.settings.has('last_detected_group_id'), false);

    // 3. /課表 in the configured class group DOES set last_daily_schedule_date
    await sendWebhook({
      webhookEventId: 'evt_sched_class_001',
      type: 'message',
      replyToken: 'reply_sched_class_001',
      source: { type: 'group', groupId: 'C_CLASS_OFFICIAL', userId: 'U_CLASS_STU' },
      message: { type: 'text', text: '/課表' },
    });
    assert.match(db.tables.settings.get('last_daily_schedule_date') ?? '', /^\d{4}-\d{2}-\d{2}$/);

    // 4. Subsequent chat messages in the same group do NOT re-fetch group summary (throttled per isolate).
    const callsAfterFirst = summaryCalls;
    await sendWebhook({
      webhookEventId: 'evt_chat_class_002',
      type: 'message',
      replyToken: 'reply_chat_class_002',
      source: { type: 'group', groupId: 'C_CLASS_OFFICIAL', userId: 'U_CLASS_STU' },
      message: { type: 'text', text: '哈囉大家好' },
    });
    assert.equal(summaryCalls, callsAfterFirst);
  });

  it('prevents duplicate todos when pending_tasks is confirmed concurrently', async () => {
    await upsertLineGroupMember(env, 'C_TEST_GROUP', 'U_RACE_001');
    db.tables.settings.set('line_group_id', 'C_TEST_GROUP');
    invalidateSettingsCache();

    const student = await createSession(env, {
      userId: 'U_RACE_001',
      displayName: 'RaceStudent',
      seatNumber: 8,
      isAdmin: false,
    });

    await createPendingTask(env, {
      id: 'pt_race_001',
      rawText: '明天數學小考',
      createdByUserId: 'U_RACE_001',
      tasks: [
        {
          date: '2026-09-01',
          week: 1,
          day_of_week: 2,
          day_name: '星期二',
          period: 6,
          period_name: '第六節',
          subject: '數學',
          slot_key: '6-2',
          category: 'exam',
          category_tag: '[考]',
          content: '小考第一章',
          text: '小考第一章',
        },
      ],
    });

    const makeReq = () =>
      app.fetch(
        new Request('https://morrow.test/api/confirm-pending-task', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${student.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ taskId: 'pt_race_001' }),
        }),
        env
      );

    const [res1, res2] = await Promise.all([makeReq(), makeReq()]);
    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 404]);

    const stored = JSON.parse(db.tables.todos.get('all'));
    assert.equal((stored['w1_6-2'] ?? []).length, 1);
  });

  it('records contributions without scanning the contributions table and handles duplicates accurately', async () => {
    db.resetCounters();
    const items = [
      {
        text: '[考試] 國文默寫',
        category: 'exam',
        author: { userId: 'U_CONTRIB_1', displayName: '小王', seatNumber: 5 },
        createdAt: '2026-09-01T08:00:00.000Z',
      },
      {
        text: '[作業] 英文習作',
        category: 'homework',
        author: { userId: 'U_CONTRIB_1', displayName: '小王', seatNumber: 5 },
        createdAt: '2026-09-01T08:01:00.000Z',
      },
    ];

    const first = await recordContributions(env, items);
    assert.equal(first.inserted, 2);
    assert.equal(
      db.readSql.some((s) => /FROM contributions/i.test(s)),
      false,
      'recordContributions must not SELECT from contributions'
    );

    const second = await recordContributions(env, items);
    assert.equal(second.inserted, 0);
    assert.equal(db.tables.contributions.length, 2);
  });

  it('merges concurrent POST /api/todos saves via CAS retry without losing either student item', async () => {
    await upsertLineGroupMember(env, 'C_TEST_GROUP', 'U_CAS_A');
    await upsertLineGroupMember(env, 'C_TEST_GROUP', 'U_CAS_B');
    db.tables.settings.set('line_group_id', 'C_TEST_GROUP');
    invalidateSettingsCache();

    const alice = await createSession(env, { userId: 'U_CAS_A', displayName: 'Alice', seatNumber: 1 });
    const bob = await createSession(env, { userId: 'U_CAS_B', displayName: 'Bob', seatNumber: 2 });

    const origExecute = db._execute.bind(db);
    let injectedConflict = false;
    db._execute = async (rawSql, params) => {
      // Simulate Bob committing right after Alice reads `todos` and before Alice's CAS UPDATE runs.
      if (!injectedConflict && /^UPDATE todos SET data =/i.test(rawSql.replace(/\s+/g, ' ').trim())) {
        injectedConflict = true;
        db.tables.todos.set(
          'all',
          JSON.stringify({
            'w1_2-1': [
              {
                text: '[作業] Bob 的作業',
                category: 'homework',
                author: { userId: 'U_CAS_B', displayName: 'Bob', seatNumber: 2 },
                createdAt: '2026-09-02T01:00:00.000Z',
              },
            ],
          })
        );
      }
      return origExecute(rawSql, params);
    };

    const res = await app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          todos: {
            'w1_1-1': [
              {
                text: '[考試] Alice 的小考',
                category: 'exam',
                createdAt: '2026-09-02T01:00:01.000Z',
              },
            ],
          },
        }),
      }),
      env
    );
    assert.equal(res.status, 200);
    assert.equal(injectedConflict, true);

    const stored = JSON.parse(db.tables.todos.get('all'));
    assert.equal(stored['w1_1-1']?.length, 1);
    assert.equal(stored['w1_2-1']?.length, 1);
    assert.equal(stored['w1_2-1'][0].text, '[作業] Bob 的作業');
    assert.equal(bob.user.userId, 'U_CAS_B');
  });

  it('reflects admin user displayName updates immediately in active sessions via single-query join', async () => {
    await upsertLineGroupMember(env, 'C_TEST_GROUP', 'U_RENAME_STU');
    db.tables.settings.set('line_group_id', 'C_TEST_GROUP');
    invalidateSettingsCache();

    const admin = await createSession(env, {
      userId: 'admin_rename_001',
      displayName: 'Admin',
      isAdmin: true,
    });
    const student = await createSession(env, {
      userId: 'U_RENAME_STU',
      displayName: 'OldName',
      seatNumber: 12,
    });

    const renameRes = await app.fetch(
      new Request('https://morrow.test/api/users/U_RENAME_STU', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ displayName: 'NewName', seatNumber: 12 }),
      }),
      env
    );
    assert.equal(renameRes.status, 200);

    // Warm settings cache then verify GET /api/auth/session uses 1 D1 read for auth and returns NewName.
    db.resetCounters();
    const sessionRes = await app.fetch(
      new Request('https://morrow.test/api/auth/session', {
        headers: { Authorization: `Bearer ${student.token}` },
      }),
      env
    );
    assert.equal(sessionRes.status, 200);
    const body = await sessionRes.json();
    assert.equal(body.user.displayName, 'NewName');
    assert.equal(db.reads, 1, 'session verification on warm settings cache should take 1 D1 read');
  });

  it('skips overnight seat reminder scans and prunes old audit logs and classroom keys in weekly cron cleanup', async () => {
    await createSeatReminder(env, {
      title: '值日生',
      mode: 'order',
      schedule_time: '07:30',
      schedule_days: '1,2,3,4,5',
      seat_min: 1,
      seat_max: 45,
      count_per_time: 2,
    });

    // 2026-09-24 03:00 Asia/Taipei -> 2026-09-23T19:00:00Z (overnight weekday)
    db.resetCounters();
    const overnight = await runScheduledCron(env, Date.parse('2026-09-23T19:00:00.000Z'));
    assert.equal(overnight.skipped, false);
    assert.equal(overnight.seatRemindersDispatched, 0);
    assert.equal(
      db.readSql.some((s) => /FROM seat_reminders/i.test(s)),
      false,
      'overnight cron should not scan seat_reminders'
    );

    // Seed old audit log (>90 days) and expired classroom key (>30 days)
    const cleanupMs = Date.parse('2026-09-18T15:50:00.000Z'); // Friday 23:50 Taipei
    db.tables.audit_logs.push({
      id: 1,
      actor_user_id: 'admin_1',
      action: 'old_action',
      target: null,
      detail: null,
      created_at: '2026-01-01 00:00:00',
    });
    db.tables.audit_logs.push({
      id: 2,
      actor_user_id: 'admin_1',
      action: 'recent_action',
      target: null,
      detail: null,
      created_at: '2026-09-18 00:00:00',
    });
    db.tables.classroom_access_keys.push({
      id: 1,
      key_hash: 'h_old',
      key_hint: 'AB•••C',
      label: 'Old',
      created_by_user_id: 'admin_1',
      expires_at: cleanupMs - 40 * 86_400_000,
      revoked_at: null,
      last_used_at: null,
      created_at: '2026-01-01 00:00:00',
    });
    db.tables.classroom_access_keys.push({
      id: 2,
      key_hash: 'h_recent',
      key_hint: 'DE•••F',
      label: 'Recent',
      created_by_user_id: 'admin_1',
      expires_at: cleanupMs + 3600_000,
      revoked_at: null,
      last_used_at: null,
      created_at: '2026-09-18 00:00:00',
    });

    const fridayNight = await runScheduledCron(env, cleanupMs);
    assert.equal(fridayNight.cleanedUp, true);
    assert.equal(db.tables.audit_logs.length, 1);
    assert.equal(db.tables.audit_logs[0].action, 'recent_action');
    assert.equal(db.tables.classroom_access_keys.length, 1);
    assert.equal(db.tables.classroom_access_keys[0].label, 'Recent');
    assert.equal(db.tables.settings.get('last_weekly_cleanup_date'), '2026-09-18');
  });
});
