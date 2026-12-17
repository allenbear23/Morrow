import { DAYS, HOLIDAYS, SEMESTER_START, TOTAL_WEEKS, type Day } from './school';

const DAY_MS = 86_400_000;

// Calendar dates are handled as local midnight; the class is in Taiwan and so are its users.
export function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function dateKey(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function addDays(d: Date, n: number) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function semesterStart() {
  return new Date(SEMESTER_START.year, SEMESTER_START.month - 1, SEMESTER_START.day);
}

export function clampWeek(week: number) {
  return Math.min(TOTAL_WEEKS, Math.max(1, week));
}

/** The semester week that contains `d`, unclamped (week 1 starts on SEMESTER_START). */
export function weekOf(d: Date) {
  const diff = Math.round((startOfDay(d).getTime() - semesterStart().getTime()) / DAY_MS);
  return Math.floor(diff / 7) + 1;
}

export function dateOf(week: number, day: Day) {
  return addDays(semesterStart(), (week - 1) * 7 + (day - 1));
}

/** Monday to Friday of a week as "12/14 – 12/18". */
export function weekRangeLabel(week: number) {
  const a = dateOf(week, 1);
  const b = dateOf(week, 5);
  return `${a.getMonth() + 1}/${a.getDate()} – ${b.getMonth() + 1}/${b.getDate()}`;
}

/** 1 for Monday … 5 for Friday; null on a weekend. */
export function schoolDayOf(d: Date): Day | null {
  const js = d.getDay();
  return js >= 1 && js <= 5 ? (js as Day) : null;
}

export function isSchoolDay(d: Date) {
  return schoolDayOf(d) !== null && !HOLIDAYS[dateKey(d)];
}

/** The next school day after `now`: skips weekends and national holidays (rule 10). */
export function nextSchoolDay(now: Date) {
  let d = addDays(startOfDay(now), 1);
  for (let i = 0; i < 30 && !isSchoolDay(d); i += 1) d = addDays(d, 1);
  return d;
}

/** The week the home screen shows: this week on school days, next week from Saturday. */
export function homeWeek(now: Date) {
  const js = now.getDay();
  const base = js === 6 || js === 0 ? addDays(startOfDay(now), js === 6 ? 2 : 1) : now;
  return clampWeek(weekOf(base));
}

export function slotKey(period: number, day: Day) {
  return `${period}-${day}`;
}

export function fullKey(week: number, period: number, day: Day) {
  return `w${week}_${slotKey(period, day)}`;
}

/** Splits "w12_3-4" into its week, period and day. */
export function parseFullKey(key: string) {
  const m = /^w(\d+)_(\d+)-([1-5])$/.exec(key);
  if (!m) return null;
  return { week: Number(m[1]), period: Number(m[2]), day: Number(m[3]) as Day };
}

export { DAYS };
