// Browser Date wrappers backed by timezone-safe Asia/Taipei helpers in shared/dates.ts.
import {
  DAYS,
  addDaysToKey,
  clampWeek,
  dateKeyOf,
  dayOfWeekOfKey,
  diffDays,
  displayDateTitle,
  formatDateKey,
  fullSlotKey,
  getTaipeiNowParts,
  holidayName,
  homeWeek as sharedHomeWeek,
  isHoliday,
  isSchoolDay as sharedIsSchoolDay,
  isWeekend,
  nextBusinessDay,
  parseDateKey,
  parseFullSlotKey,
  schoolDayOfKey,
  slotKey,
  weekOf as sharedWeekOf,
  weekRangeLabel,
} from '@shared/dates';
import type { Period, SchoolDay } from '@shared/school';

export {
  DAYS,
  addDaysToKey,
  clampWeek,
  dateKeyOf,
  dayOfWeekOfKey,
  diffDays,
  displayDateTitle,
  formatDateKey,
  fullSlotKey,
  getTaipeiNowParts,
  holidayName,
  isHoliday,
  isWeekend,
  nextBusinessDay,
  parseDateKey,
  parseFullSlotKey,
  schoolDayOfKey,
  slotKey,
  weekRangeLabel,
};

function safeCalendarDate(key: string): Date {
  const { year, month, day } = parseDateKey(key);
  // Choose a time of day that falls on the exact same YYYY-MM-DD in BOTH Asia/Taipei (UTC+8)
  // and the host's local timezone across all IANA offsets (UTC-12..UTC+14), so both
  // formatDateKey(d) and local d.getDate() always agree on the calendar date.
  const probe = new Date(Date.UTC(year, month - 1, day, 4, 0, 0));
  const localOffsetMin = -probe.getTimezoneOffset();
  const lo = Math.max(0, localOffsetMin - 480);
  const hi = Math.min(1440, localOffsetMin + 960);
  const midMin = Math.floor((lo + hi) / 2);
  return new Date(year, month - 1, day, Math.floor(midMin / 60), midMin % 60, 0, 0);
}

export function startOfDay(d: Date): Date {
  return safeCalendarDate(formatDateKey(d));
}

export function dateKey(d: Date | string): string {
  return formatDateKey(d);
}

export function addDays(d: Date, n: number): Date {
  return safeCalendarDate(addDaysToKey(formatDateKey(d), n));
}

export function weekOf(d: Date | string): number {
  return sharedWeekOf(d);
}

export function dateOf(week: number, day: SchoolDay): Date {
  return safeCalendarDate(dateKeyOf(week, day));
}

export function schoolDayOf(d: Date | string): SchoolDay | null {
  return schoolDayOfKey(formatDateKey(d));
}

export function isSchoolDay(d: Date | string): boolean {
  return sharedIsSchoolDay(d);
}

export function nextSchoolDay(now: Date): Date {
  return safeCalendarDate(nextBusinessDay(now));
}

export function homeWeek(now: Date = new Date()): number {
  return sharedHomeWeek(now);
}

export function fullKey(week: number, period: Period, day: SchoolDay): string {
  return fullSlotKey(week, period, day);
}

export function parseFullKey(key: string) {
  return parseFullSlotKey(key);
}
