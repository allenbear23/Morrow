// Timezone-safe Asia/Taipei (UTC+8, no DST) calendar helpers shared by Worker and Web.
// All arithmetic runs in UTC against canonical YYYY-MM-DD keys so results never drift
// across host timezones (e.g. Cloudflare Workers UTC vs local browsers).

import {
  DAYS,
  FULL_DAY_NAMES,
  HOLIDAYS,
  SEMESTER_START,
  SEMESTER_START_KEY,
  TOTAL_WEEKS,
  isPeriod,
  isSchoolDayNumber,
  type Period,
  type SchoolDay,
} from './school.ts';

export type DateKey = string;

const DAY_MS = 86_400_000;
// Asia/Taipei has observed fixed UTC+8 since 1979 (no DST).
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export interface DateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function isValidDateKey(value: string): boolean {
  const match = DATE_KEY_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() + 1 === month &&
    probe.getUTCDate() === day
  );
}

export function parseDateKey(dateKey: string): DateParts {
  if (!isValidDateKey(dateKey)) {
    throw new RangeError(`Invalid date key: "${dateKey}" (expected YYYY-MM-DD)`);
  }
  const match = DATE_KEY_PATTERN.exec(dateKey);
  if (!match) {
    throw new RangeError(`Invalid date key: "${dateKey}"`);
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

function toUtcMs(dateKey: string): number {
  const { year, month, day } = parseDateKey(dateKey);
  return Date.UTC(year, month - 1, day);
}

function fromUtcMs(utcMs: number): DateKey {
  const d = new Date(utcMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** Converts a Date instant (evaluated in Asia/Taipei) or YYYY-MM-DD key into a DateKey. */
export function formatDateKey(input: Date | string): DateKey {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (isValidDateKey(trimmed)) return trimmed;
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new RangeError(`Invalid date input: "${input}"`);
    }
    return formatDateKey(parsed);
  }
  if (Number.isNaN(input.getTime())) {
    throw new RangeError('Invalid Date object');
  }
  const taipeiShifted = new Date(input.getTime() + TAIPEI_OFFSET_MS);
  return `${taipeiShifted.getUTCFullYear()}-${pad2(taipeiShifted.getUTCMonth() + 1)}-${pad2(taipeiShifted.getUTCDate())}`;
}

export interface TaipeiNowParts {
  readonly dateKey: DateKey;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly dayOfWeek: number;
  readonly hour: number;
  readonly minute: number;
  readonly timeHHMM: string;
}

/** Returns current calendar date, weekday (0=Sun..6=Sat), and HH:MM in Asia/Taipei. */
export function getTaipeiNowParts(now: Date = new Date()): TaipeiNowParts {
  const shifted = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dayOfWeek = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    dateKey: `${year}-${pad2(month)}-${pad2(day)}`,
    year,
    month,
    day,
    dayOfWeek,
    hour,
    minute,
    timeHHMM: `${pad2(hour)}:${pad2(minute)}`,
  };
}

export function addDaysToKey(dateKey: string, deltaDays: number): DateKey {
  return fromUtcMs(toUtcMs(dateKey) + deltaDays * DAY_MS);
}

/** Signed difference in calendar days: positive when `toKey` is after `fromKey`. */
export function diffDays(fromKey: string, toKey: string): number {
  return Math.round((toUtcMs(toKey) - toUtcMs(fromKey)) / DAY_MS);
}

/** 0 = Sunday, 1 = Monday, ..., 6 = Saturday. */
export function dayOfWeekOfKey(dateKey: string): number {
  return new Date(toUtcMs(dateKey)).getUTCDay();
}

/** 1 = Monday .. 5 = Friday, or null on Saturday/Sunday. */
export function schoolDayOfKey(dateKey: string): SchoolDay | null {
  const dow = dayOfWeekOfKey(dateKey);
  return isSchoolDayNumber(dow) ? dow : null;
}

export function isWeekend(input: Date | string): boolean {
  const dow = dayOfWeekOfKey(formatDateKey(input));
  return dow === 0 || dow === 6;
}

export function isHoliday(
  input: Date | string,
  holidays: Readonly<Record<string, string>> = HOLIDAYS
): boolean {
  return Boolean(holidays[formatDateKey(input)]);
}

export function holidayName(
  input: Date | string,
  holidays: Readonly<Record<string, string>> = HOLIDAYS
): string | null {
  return holidays[formatDateKey(input)] ?? null;
}

export function isSchoolDay(
  input: Date | string,
  holidays: Readonly<Record<string, string>> = HOLIDAYS
): boolean {
  const key = formatDateKey(input);
  return !isWeekend(key) && !isHoliday(key, holidays);
}

/**
 * Returns the first school day (Mon-Fri, non-holiday) strictly after `input`.
 * Used by both evening schedule push (Fri afternoon sends Mon) and web "tomorrow" view.
 */
export function nextBusinessDay(
  input: Date | string,
  holidays: Readonly<Record<string, string>> = HOLIDAYS
): DateKey {
  const startKey = formatDateKey(input);
  for (let step = 1; step <= 366; step += 1) {
    const candidate = addDaysToKey(startKey, step);
    if (isSchoolDay(candidate, holidays)) {
      return candidate;
    }
  }
  return addDaysToKey(startKey, 1);
}

export function clampWeek(week: number): number {
  return Math.min(TOTAL_WEEKS, Math.max(1, Math.trunc(week)));
}

/** Unclamped semester week index containing `input` (week 1 starts on SEMESTER_START). */
export function weekOf(input: Date | string): number {
  const diff = diffDays(SEMESTER_START_KEY, formatDateKey(input));
  return Math.floor(diff / 7) + 1;
}

export function dateKeyOf(week: number, day: SchoolDay): DateKey {
  const startMs = Date.UTC(SEMESTER_START.year, SEMESTER_START.month - 1, SEMESTER_START.day);
  return fromUtcMs(startMs + ((week - 1) * 7 + (day - 1)) * DAY_MS);
}

/** Monday to Friday of a semester week formatted as "8/31 – 9/4". */
export function weekRangeLabel(week: number): string {
  const mon = parseDateKey(dateKeyOf(week, 1));
  const fri = parseDateKey(dateKeyOf(week, 5));
  return `${mon.month}/${mon.day} – ${fri.month}/${fri.day}`;
}

/** Week shown on home/timetable: current week Mon-Fri, next week starting Saturday. */
export function homeWeek(input: Date | string = new Date()): number {
  const key = formatDateKey(input);
  const dow = dayOfWeekOfKey(key);
  const baseKey = dow === 6 ? addDaysToKey(key, 2) : dow === 0 ? addDaysToKey(key, 1) : key;
  return clampWeek(weekOf(baseKey));
}

export function slotKey(period: Period, day: SchoolDay): string {
  return `${period}-${day}`;
}

export function fullSlotKey(week: number, period: Period, day: SchoolDay): string {
  return `w${week}_${slotKey(period, day)}`;
}

export interface ParsedSlotKey {
  readonly week: number;
  readonly period: Period;
  readonly day: SchoolDay;
}

/** Parses canonical "w12_3-4" (week, period, day) slot keys. */
export function parseFullSlotKey(key: string): ParsedSlotKey | null {
  const match = /^w(\d+)_(\d+)-([1-5])$/.exec(key);
  if (!match) return null;
  const week = Number(match[1]);
  const period = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(week) || week < 1 || !isPeriod(period) || !isSchoolDayNumber(day)) {
    return null;
  }
  return { week, period, day };
}

/** Formats YYYY-MM-DD as a Traditional Chinese month-day and weekday title. */
export function displayDateTitle(dateKey: string): string {
  const { month, day } = parseDateKey(dateKey);
  const dow = dayOfWeekOfKey(dateKey);
  const dayLabel = FULL_DAY_NAMES[dow] ?? '星期一';
  return `${month}月${day}日 ${dayLabel}`;
}

export { DAYS };
