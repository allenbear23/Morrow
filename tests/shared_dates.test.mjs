import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToKey,
  clampWeek,
  dateKeyOf,
  diffDays,
  displayDateTitle,
  formatDateKey,
  fullSlotKey,
  getTaipeiNowParts,
  holidayName,
  homeWeek,
  isHoliday,
  isSchoolDay,
  isValidDateKey,
  isWeekend,
  nextBusinessDay,
  parseFullSlotKey,
  weekOf,
  weekRangeLabel,
} from '../shared/dates.ts';

describe('shared/dates timezone-safe Asia/Taipei calendar helpers', () => {
  it('converts UTC instants to Asia/Taipei (UTC+8) calendar dates without host TZ drift', () => {
    // 2026-09-24T15:59:59Z is 2026-09-24 23:59:59 Asia/Taipei
    assert.equal(formatDateKey(new Date('2026-09-24T15:59:59Z')), '2026-09-24');
    // 2026-09-24T16:00:00Z is 2026-09-25 00:00:00 Asia/Taipei (Mid-Autumn Festival)
    assert.equal(formatDateKey(new Date('2026-09-24T16:00:00Z')), '2026-09-25');

    const parts = getTaipeiNowParts(new Date('2026-08-30T23:30:00Z'));
    assert.equal(parts.dateKey, '2026-08-31');
    assert.equal(parts.dayOfWeek, 1); // Monday
    assert.equal(parts.timeHHMM, '07:30');
  });

  it('validates real calendar dates and rejects impossible dates', () => {
    assert.equal(isValidDateKey('2026-08-31'), true);
    assert.equal(isValidDateKey('2026-02-28'), true);
    assert.equal(isValidDateKey('2026-02-29'), false);
    assert.equal(isValidDateKey('2026-04-31'), false);
    assert.equal(isValidDateKey('2026-13-01'), false);
    assert.equal(isValidDateKey('2026/08/31'), false);
  });

  it('identifies weekends, holidays, and school days', () => {
    assert.equal(isWeekend('2026-09-05'), true); // Saturday
    assert.equal(isWeekend('2026-09-06'), true); // Sunday
    assert.equal(isWeekend('2026-09-07'), false); // Monday

    assert.equal(isHoliday('2026-09-25'), true);
    assert.equal(holidayName('2026-09-25'), '中秋節');
    assert.equal(isHoliday('2026-09-24'), false);
    assert.equal(holidayName('2026-09-24'), null);

    assert.equal(isSchoolDay('2026-09-24'), true);
    assert.equal(isSchoolDay('2026-09-25'), false);
    assert.equal(isSchoolDay('2026-09-26'), false);
  });

  it('advances nextBusinessDay across weekends and multi-day holiday stretches', () => {
    // Ordinary weekday: Mon -> Tue
    assert.equal(nextBusinessDay('2026-08-31'), '2026-09-01');
    // Ordinary Friday -> next Monday
    assert.equal(nextBusinessDay('2026-09-04'), '2026-09-07');
    // Thu 2026-09-24 skips Fri 09-25 (Mid-Autumn), Sat, Sun, Mon 09-28 (Teachers Day) -> Tue 09-29
    assert.equal(nextBusinessDay('2026-09-24'), '2026-09-29');
    // Thu 2026-10-08 skips Fri 10-09 (National Day holiday) + weekend -> Mon 10-12
    assert.equal(nextBusinessDay('2026-10-08'), '2026-10-12');
    // Fri 2026-10-23 skips weekend + Mon 10-26 (Retrocession Day holiday) -> Tue 10-27
    assert.equal(nextBusinessDay('2026-10-23'), '2026-10-27');
    // Thu 2026-12-31 skips Fri 2027-01-01 (New Year Day) + weekend -> Mon 2027-01-04
    assert.equal(nextBusinessDay('2026-12-31'), '2027-01-04');
  });

  it('calculates semester weeks, homeWeek transitions, and slot keys accurately', () => {
    assert.equal(weekOf('2026-08-31'), 1);
    assert.equal(weekOf('2026-09-06'), 1);
    assert.equal(weekOf('2026-09-07'), 2);
    assert.equal(clampWeek(0), 1);
    assert.equal(clampWeek(99), 21);

    assert.equal(dateKeyOf(1, 1), '2026-08-31');
    assert.equal(dateKeyOf(1, 5), '2026-09-04');
    assert.equal(weekRangeLabel(1), '8/31 – 9/4');

    // Friday stays on week 1; Saturday & Sunday advance to week 2
    assert.equal(homeWeek('2026-09-04'), 1);
    assert.equal(homeWeek('2026-09-05'), 2);
    assert.equal(homeWeek('2026-09-06'), 2);

    assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01');
    assert.equal(diffDays('2026-08-31', '2026-09-07'), 7);
    assert.equal(displayDateTitle('2026-09-29'), '9月29日 星期二');

    assert.equal(fullSlotKey(5, 2, 4), 'w5_2-4');
    assert.deepEqual(parseFullSlotKey('w5_2-4'), { week: 5, period: 2, day: 4 });
    assert.deepEqual(parseFullSlotKey('w12_9-5'), { week: 12, period: 9, day: 5 });
    assert.equal(parseFullSlotKey('w5_8-4'), null);
    assert.equal(parseFullSlotKey('w5_2-6'), null);
  });
});
