import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSeatReminder, getNextDutyDate } from '../worker/src/services/seatReminders.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

const WEEKDAYS = {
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
};

// 24 December 2026 is a Thursday and the 25th a holiday, so the school days are 24, 28, 29, 30.
const THURSDAY = '2026-12-24';

describe('the next duty of one seat', () => {
  let env;
  const add = (changes) => createSeatReminder(env, { ...WEEKDAYS, ...changes });

  beforeEach(() => {
    clearIsolateCache();
    env = { DB: new InMemoryD1Database() };
  });

  it('follows the order over a holiday and a weekend', async () => {
    await add({ current_state: { last_seat: 2 } });
    assert.equal(await getNextDutyDate(env, 3, THURSDAY), '2026-12-24');
    assert.equal(await getNextDutyDate(env, 6, THURSDAY), '2026-12-28');
    assert.equal(await getNextDutyDate(env, 1, THURSDAY), '2026-12-29');
  });

  it('starts from what was already given out today', async () => {
    await add({ current_state: { last_seat: 2, last_assigned: [1, 2], last_assigned_date: THURSDAY } });
    assert.equal(await getNextDutyDate(env, 2, THURSDAY), '2026-12-24');
    assert.equal(await getNextDutyDate(env, 3, THURSDAY), '2026-12-28');
  });

  it('reads fixed groups from the calendar', async () => {
    await add({ mode: 'fixed_groups', fixed_groups: [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]], anchor_week_start: '2026-12-21' });
    assert.equal(await getNextDutyDate(env, 7, THURSDAY), '2026-12-24');
    // One week after the anchor each group moves one weekday later, so the first is on Tuesday.
    assert.equal(await getNextDutyDate(env, 1, THURSDAY), '2026-12-29');
  });

  it('takes the nearest of several duties and leaves out the ones switched off', async () => {
    await add({ current_state: { last_seat: 4 }, is_active: false });
    await add({ current_state: { last_seat: 6 } });
    assert.equal(await getNextDutyDate(env, 5, THURSDAY), '2026-12-29');
    await add({ schedule_days: '1', count_per_time: 1, current_state: { last_seat: 4 } });
    assert.equal(await getNextDutyDate(env, 5, THURSDAY), '2026-12-28');
  });

  it('gives no date when nobody can know it', async () => {
    assert.equal(await getNextDutyDate(env, 1, THURSDAY), null);
    await add({ mode: 'random' });
    assert.equal(await getNextDutyDate(env, 1, THURSDAY), null);
    await add({});
    assert.equal(await getNextDutyDate(env, 40, THURSDAY), null);
  });
});
