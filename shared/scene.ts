// What the sky above the timetable says: one sentence about the moment it is now.
import { dateKeyOf, formatDateKey, getTaipeiNowParts, isSchoolDay, nextBusinessDay, schoolDayOfKey, weekOf } from './dates.ts';
import {
  CATEGORY_RANK,
  DAYS,
  DAY_SHORT,
  PERIODS,
  PERIOD_INFOS,
  examOn,
  subjectFor,
  type ClassPeriod,
  type Period,
  type SchoolDay,
  type TodoCategory,
} from './school.ts';

export interface Moment {
  /** `lessons` until the last lesson of a school day ends, `after` for the rest of the time. */
  readonly mode: 'lessons' | 'after';
  /** The day the page is about: today during lessons, otherwise the next school day. */
  readonly dateKey: string;
  readonly week: number;
  readonly day: SchoolDay;
  /** How that day is named from now: today, tomorrow or its weekday. */
  readonly when: string;
  /** The lesson being taught, or null in a break. */
  readonly current: ClassPeriod | null;
  /** The lesson after a break, or null while one is being taught. */
  readonly next: ClassPeriod | null;
}

export interface OpenItem {
  readonly period: Period;
  readonly category: TodoCategory;
}

function endOf(period: ClassPeriod): string {
  return PERIOD_INFOS.find((info) => info.period === period)!.timeRange.slice(-5);
}

function startOf(period: ClassPeriod): string {
  return PERIOD_INFOS.find((info) => info.period === period)!.startTime;
}

export function momentOf(now: Date): Moment {
  const { dateKey: today, timeHHMM: time } = getTaipeiNowParts(now);
  const upcoming = PERIODS.find((period) => time < endOf(period)) ?? null;
  if (isSchoolDay(today) && upcoming !== null) {
    const teaching = time >= startOf(upcoming);
    return {
      mode: 'lessons',
      dateKey: today,
      week: weekOf(today),
      day: schoolDayOfKey(today)!,
      when: '今天',
      current: teaching ? upcoming : null,
      next: teaching ? null : upcoming,
    };
  }
  const key = nextBusinessDay(now);
  const day = schoolDayOfKey(key)!;
  const tomorrow = formatDateKey(new Date(now.getTime() + 86_400_000));
  return {
    mode: 'after',
    dateKey: key,
    week: weekOf(key),
    day,
    when: key === tomorrow ? '明天' : `星期${DAY_SHORT[day]}`,
    current: null,
    next: null,
  };
}

/** The most important thing first: an exam, then homework, then something to bring. */
export function byImportance(a: OpenItem, b: OpenItem): number {
  return CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category] || a.period - b.period;
}

export function headline(moment: Moment, open: readonly OpenItem[]): string {
  if (examOn(moment.dateKey)) return `${moment.when}段考`;
  const subject = (period: ClassPeriod) => subjectFor(moment.week, moment.day, period).full;
  if (moment.current !== null) return `現在上${subject(moment.current)}`;
  if (moment.next !== null) return `下一節${subject(moment.next)}`;
  if (open.length === 0) return `${moment.when}沒有事`;
  const exams = open.filter((item) => item.category === 'exam' && item.period !== 9);
  if (exams.length === 1) return `${moment.when}考${subject(exams[0]!.period as ClassPeriod)}`;
  if (exams.length > 1) return `${moment.when}考 ${exams.length} 科`;
  return `${moment.when}有 ${open.length} 件事`;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Live remaining minutes to the next bell during school hours, or null after school. */
export function countdownLabel(now: Date, moment: Moment): string | null {
  if (moment.mode !== 'lessons') return null;
  const { timeHHMM } = getTaipeiNowParts(now);
  const nowMin = toMinutes(timeHHMM);
  if (moment.current !== null) {
    const left = toMinutes(endOf(moment.current)) - nowMin;
    if (left <= 0) return null;
    return left <= 1 ? '快下課了' : `距離下課 ${left} 分鐘`;
  }
  if (moment.next !== null) {
    const left = toMinutes(startOf(moment.next)) - nowMin;
    if (left <= 0) return null;
    return left <= 1 ? '馬上上課' : `距離下節 ${left} 分鐘`;
  }
  return null;
}

/** The name of a week as seen from today. */
export function weekName(week: number, now: Date): string {
  const distance = week - weekOf(now);
  if (distance === 0) return '本週';
  if (distance === 1) return '下週';
  if (distance === -1) return '上週';
  return `第 ${week} 週`;
}

/** What the sky says about a week other than the one the page opens on. */
export function weekHeadline(week: number, now: Date, open: readonly (OpenItem & { readonly day: SchoolDay })[]): string {
  // A week is over once the page has moved on to the next one, which can be before its Friday.
  if (week < momentOf(now).week) return `${weekName(week, now)}結束了`;
  if (DAYS.some((day) => examOn(dateKeyOf(week, day)))) return `${weekName(week, now)}段考`;
  const exams = open.filter((item) => item.category === 'exam' && item.period !== 9);
  const prefix = week === weekOf(now) + 1 ? '下週' : '週';
  if (exams.length === 1) {
    const { day, period } = exams[0]!;
    return `${prefix}${DAY_SHORT[day]}考${subjectFor(week, day, period as ClassPeriod).full}`;
  }
  if (exams.length > 1) return `${weekName(week, now)}考 ${exams.length} 科`;
  if (open.length > 0) return `${weekName(week, now)}有 ${open.length} 件事`;
  return `${weekName(week, now)}還沒有事`;
}
