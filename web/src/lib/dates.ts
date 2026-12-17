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

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function dateKey(d: Date | string): string {
  return formatDateKey(d);
}

export function addDays(d: Date, n: number): Date {
  const key = addDaysToKey(formatDateKey(d), n);
  const parts = parseDateKey(key);
  return new Date(parts.year, parts.month - 1, parts.day);
}

export function weekOf(d: Date | string): number {
  return sharedWeekOf(d);
}

export function dateOf(week: number, day: SchoolDay): Date {
  const parts = parseDateKey(dateKeyOf(week, day));
  return new Date(parts.year, parts.month - 1, parts.day);
}

export function schoolDayOf(d: Date | string): SchoolDay | null {
  return schoolDayOfKey(formatDateKey(d));
}

export function isSchoolDay(d: Date | string): boolean {
  return sharedIsSchoolDay(d);
}

export function nextSchoolDay(now: Date): Date {
  const parts = parseDateKey(nextBusinessDay(now));
  return new Date(parts.year, parts.month - 1, parts.day);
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
