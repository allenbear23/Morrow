import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSeatReminder,
  executeSeatReminder,
  getFixedGroupSeatsForDate,
  getScheduledDutiesForDate,
  getSeatReminderById,
  pickSeatsAndMatchUsers,
  resetSeatReminderState,
  setSeatReminderNextSeat,
  updateSeatReminder,
} from '../worker/src/services/seatReminders.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

function makeEnv(db) {
  return {
    DB: db,
    LINE_CHANNEL_ACCESS_TOKEN: '',
    SITE_URL: 'https://morrow.example.com',
  };
}

describe('worker seat reminders (4 modes + holiday skip)', () => {
  let db;
  let env;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    db = new InMemoryD1Database();
    env = makeEnv(db);
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('mode: order rotates sequentially, skips excluded seats, wraps around, and advances even when LINE push fails', async () => {
    const created = await createSeatReminder(env, {
      title: '每日值日生',
      content: '擦黑板',
      mode: 'order',
      count_per_time: 2,
      seat_min: 1,
      seat_max: 6,
      exclude_seats: '3',
      schedule_time: '07:30',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
      next_seat: 2,
    });

    const run1 = await executeSeatReminder(env, created.id, {
      sendLine: false,
      dryRun: false,
      targetDateKey: '2026-09-01',
    });
    assert.deepEqual(run1.pickedSeats, [2, 4]);

    const run2 = await executeSeatReminder(env, created.id, {
      sendLine: false,
      dryRun: false,
      targetDateKey: '2026-09-02',
    });
    assert.deepEqual(run2.pickedSeats, [5, 6]);

    // Wraps cleanly around to 1, 2
    const run3 = await executeSeatReminder(env, created.id, {
      sendLine: false,
      dryRun: false,
      targetDateKey: '2026-09-03',
    });
    assert.deepEqual(run3.pickedSeats, [1, 2]);

    // Updating exclude_seats advances past excluded last_seat instead of resetting to 1
    await updateSeatReminder(env, created.id, { exclude_seats: '2,3' });
    const afterExclude = await getSeatReminderById(env, created.id);
    assert.equal(afterExclude?.next_seat, 4);

    // Failed LINE push still advances the rotation (e.g. monthly quota 429) and logs the failure
    env.LINE_CHANNEL_ACCESS_TOKEN = 'unit-test-line-access-fixture';
    db.tables.settings.set('line_group_id', 'C_TEST_GROUP');
    clearIsolateCache();
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes('/v2/bot/message/push'));
      return new Response(
        JSON.stringify({ message: 'You have reached your monthly limit.' }),
        { status: 429 }
      );
    };
    const failedPushRun = await executeSeatReminder(env, created.id, {
      sendLine: true,
      dryRun: false,
      targetDateKey: '2026-09-04',
    });
    assert.deepEqual(failedPushRun.pickedSeats, [4, 5]);
    assert.equal(failedPushRun.pushSent, false);
    assert.match(failedPushRun.pushError ?? '', /429/);

    const afterFail = await getSeatReminderById(env, created.id);
    assert.equal(afterFail?.current_state.last_assigned_date, '2026-09-04');
    assert.deepEqual(afterFail?.current_state.last_assigned, [4, 5]);
    assert.equal(afterFail?.next_seat, 6);
    const lastLog = db.tables.line_push_logs.at(-1);
    assert.equal(lastLog?.status, 'failed');
    assert.match(String(lastLog?.error_message ?? ''), /429/);

    // Editing the reminder with the current next seat preserves today's progress
    const edited = await updateSeatReminder(env, created.id, {
      title: '每日值日生（改）',
      current_state: { next_seat: afterFail?.next_seat },
    });
    assert.equal(edited?.title, '每日值日生（改）');
    assert.deepEqual(edited?.current_state.last_assigned, [4, 5]);
    assert.equal(edited?.current_state.last_assigned_date, '2026-09-04');
    assert.equal(edited?.next_seat, 6);

    // Manual next-seat override
    const overridden = await setSeatReminderNextSeat(env, created.id, 5);
    assert.equal(overridden?.next_seat, 5);
  });

  it('advances order rotation and records failure when LINE config is missing', async () => {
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
    });

    const run = await executeSeatReminder(env, created.id, {
      sendLine: true,
      dryRun: false,
      targetDateKey: '2026-09-01',
    });
    assert.deepEqual(run.pickedSeats, [1]);
    assert.equal(run.pushSent, false);
    assert.match(run.pushError ?? '', /未設定完整的 LINE Token/);

    const after = await getSeatReminderById(env, created.id);
    assert.equal(after?.current_state.last_assigned_date, '2026-09-01');
    assert.deepEqual(after?.current_state.last_assigned, [1]);
    assert.equal(after?.next_seat, 2);
    assert.equal(db.tables.line_push_logs.at(-1)?.status, 'failed');
  });

  it('mode: random picks unique seats in pool and honors next_seat', async () => {
    const created = await createSeatReminder(env, {
      title: '作業抽查',
      content: '',
      mode: 'random',
      count_per_time: 3,
      seat_min: 1,
      seat_max: 10,
      exclude_seats: '4,7',
      schedule_time: '08:00',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
      next_seat: 9,
    });

    const res = await pickSeatsAndMatchUsers(env, created, {
      targetDateKey: '2026-09-01',
      randomFn: () => 0,
    });
    assert.equal(res.pickedSeats.length, 3);
    assert.ok(res.pickedSeats.includes(9));
    assert.ok(!res.pickedSeats.includes(4));
    assert.ok(!res.pickedSeats.includes(7));
    assert.equal(new Set(res.pickedSeats).size, 3);
  });

  it('mode: random_cycle draws every seat without repeats before resetting cycle', async () => {
    const created = await createSeatReminder(env, {
      title: '循環抽籤',
      content: '',
      mode: 'random_cycle',
      count_per_time: 2,
      seat_min: 1,
      seat_max: 5,
      exclude_seats: '3',
      schedule_time: '12:30',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
    });
    // Pool is [1, 2, 4, 5] (4 seats)
    const r1 = await executeSeatReminder(env, created.id, {
      sendLine: false,
      dryRun: false,
      targetDateKey: '2026-09-01',
    });
    const r2 = await executeSeatReminder(env, created.id, {
      sendLine: false,
      dryRun: false,
      targetDateKey: '2026-09-02',
    });
    const combined = [...r1.pickedSeats, ...r2.pickedSeats].sort((a, b) => a - b);
    assert.deepEqual(combined, [1, 2, 4, 5]);

    const midState = await getSeatReminderById(env, created.id);
    assert.equal(midState?.current_state.remaining_count, 0);

    // Next draw resets cycle cleanly
    const r3 = await executeSeatReminder(env, created.id, {
      sendLine: false,
      dryRun: false,
      targetDateKey: '2026-09-03',
    });
    assert.equal(r3.pickedSeats.length, 2);
    const afterCycleReset = await getSeatReminderById(env, created.id);
    assert.equal(afterCycleReset?.current_state.remaining_count, 2);
  });

  it('mode: fixed_groups shifts +1 weekday per week and preserves groups on reset', async () => {
    const created = await createSeatReminder(env, {
      title: '外掃',
      content: '外掃區清潔',
      mode: 'fixed_groups',
      count_per_time: 2,
      seat_min: 1,
      seat_max: 35,
      exclude_seats: '',
      schedule_time: '14:45',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
      fixed_groups: [
        [3, 10],
        [2, 11],
        [31, 28],
        [17, 34],
        [20, 27],
      ],
      anchor_week_start: '2026-11-09',
    });

    const state = created.current_state;
    // Anchor week 2026-11-09..13
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-09'), [3, 10]);
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-10'), [2, 11]);
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-13'), [20, 27]);

    // Next week shifts +1 weekday: [3, 10] moves Mon -> Tue
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-16'), [20, 27]);
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-17'), [3, 10]);

    // Weekend returns []
    assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-14'), []);

    const reset = await resetSeatReminderState(env, created.id);
    assert.deepEqual(reset?.current_state.fixed_groups, [
      [3, 10],
      [2, 11],
      [31, 28],
      [17, 34],
      [20, 27],
    ]);
    assert.equal(reset?.current_state.anchor_week_start, '2026-11-09');
  });

  it('skips national holidays in getScheduledDutiesForDate for weekday schedules', async () => {
    await createSeatReminder(env, {
      title: '平日值日',
      content: '',
      mode: 'order',
      count_per_time: 1,
      seat_min: 1,
      seat_max: 10,
      exclude_seats: '',
      schedule_time: '07:30',
      schedule_days: '1,2,3,4,5',
      send_format: 'text',
      is_active: true,
    });

    // 2026-09-24 (Thu, regular school day) -> returns duty
    const schoolDuties = await getScheduledDutiesForDate(env, '2026-09-24');
    assert.equal(schoolDuties.length, 1);

    // 2026-09-25 (Fri, Mid-Autumn Festival holiday) -> skipped
    const holidayDuties = await getScheduledDutiesForDate(env, '2026-09-25');
    assert.equal(holidayDuties.length, 0);
  });
});
