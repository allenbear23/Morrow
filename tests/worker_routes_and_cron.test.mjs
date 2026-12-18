import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import {
  createPendingTask,
  invalidateSettingsCache,
  recordUser,
  touchUserLastSeen,
  upsertLineGroupMember,
} from '../worker/src/db/repositories.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { runScheduledCron } from '../worker/src/services/cron.ts';
import { createSeatReminder, getSeatReminderById } from '../worker/src/services/seatReminders.ts';
import {
  HealthResponseSchema,
  LeaderboardResponseSchema,
  PublicConfigResponseSchema,
  SecondaryBotStatusResponseSchema,
} from '../shared/contracts.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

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

    // Public non-personal endpoints stay reachable without login.
    const schedulesRes = await app.fetch(new Request('https://morrow.test/api/schedules'), env);
    assert.equal(schedulesRes.status, 200);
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
    assert.match(json.data.pushError, /429/);
    assert.match(json.message, /已排定號碼/);
    assert.match(json.message, /LINE 推播失敗/);

    const after = await getSeatReminderById(env, created.id);
    assert.deepEqual(after?.current_state.last_assigned, [3]);
    assert.equal(after?.next_seat, 4);
  });
});
