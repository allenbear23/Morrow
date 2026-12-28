// Single source of truth for Morrow's class timetable, academic calendar,
// holidays, exam periods, and task categories across Worker and Web.

export const SCHOOL_TIMEZONE = 'Asia/Taipei';

export const SEMESTER_START = { year: 2026, month: 8, day: 31 } as const;
export const SEMESTER_START_KEY = '2026-08-31';
export const TOTAL_WEEKS = 21;

export const DAYS = [1, 2, 3, 4, 5] as const;
export type SchoolDay = (typeof DAYS)[number];

export const DAY_SHORT: Readonly<Record<SchoolDay, string>> = {
  1: '一',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
};

export const DAY_NAMES = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'] as const;
export const FULL_DAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const;

export const PERIODS = [1, 2, 3, 4, 5, 6, 7] as const;
export type ClassPeriod = (typeof PERIODS)[number];

export const OTHER_PERIOD = 9 as const;
export const ALL_PERIODS = [1, 2, 3, 4, 5, 6, 7, 9] as const;
export type Period = (typeof ALL_PERIODS)[number];

export interface PeriodInfo {
  readonly period: Period;
  readonly name: string;
  readonly startTime: string;
  readonly timeRange: string;
}

export const PERIOD_INFOS: readonly PeriodInfo[] = [
  { period: 1, name: '第一節', startTime: '08:10', timeRange: '08:10~09:00' },
  { period: 2, name: '第二節', startTime: '09:10', timeRange: '09:10~10:00' },
  { period: 3, name: '第三節', startTime: '10:10', timeRange: '10:10~11:00' },
  { period: 4, name: '第四節', startTime: '11:10', timeRange: '11:10~12:00' },
  { period: 5, name: '第五節', startTime: '13:00', timeRange: '13:00~13:50' },
  { period: 6, name: '第六節', startTime: '14:00', timeRange: '14:00~14:50' },
  { period: 7, name: '第七節', startTime: '15:10', timeRange: '15:10~16:00' },
  { period: 9, name: '其他事項', startTime: '', timeRange: '' },
] as const;

export const PERIOD_NAME: Readonly<Record<Period, string>> = {
  1: '第一節',
  2: '第二節',
  3: '第三節',
  4: '第四節',
  5: '第五節',
  6: '第六節',
  7: '第七節',
  9: '其他事項',
};

export const PERIOD_TIME: Readonly<Record<Period, string>> = {
  1: '08:10',
  2: '09:10',
  3: '10:10',
  4: '11:10',
  5: '13:00',
  6: '14:00',
  7: '15:10',
  9: '',
};

export const PERIOD_RANGE: Readonly<Record<Period, string>> = {
  1: '08:10~09:00',
  2: '09:10~10:00',
  3: '10:10~11:00',
  4: '11:10~12:00',
  5: '13:00~13:50',
  6: '14:00~14:50',
  7: '15:10~16:00',
  9: '',
};

export interface SubjectInfo {
  readonly full: string;
  readonly short: string;
  readonly isAlternating: boolean;
}

const ALTERNATING = 'alternating' as const;
type TimetableCell = SubjectInfo | typeof ALTERNATING;

function subject(full: string, short: string, isAlternating = false): SubjectInfo {
  return { full, short, isAlternating };
}

const OTHER_SUBJECT: SubjectInfo = subject('其他事項', '其他');

// TIMETABLE[period][day]
const TIMETABLE: Readonly<Record<ClassPeriod, Readonly<Record<SchoolDay, TimetableCell>>>> = {
  1: {
    1: subject('選修化學－物質與能', '選化'),
    2: subject('選修物理－力學一', '選物'),
    3: subject('音樂', '音樂'),
    4: subject('物理', '物理'),
    5: subject('美術', '美術'),
  },
  2: {
    1: subject('選修化學－物質與能', '選化'),
    2: subject('選修物理－力學一', '選物'),
    3: subject('英語文', '英文'),
    4: ALTERNATING,
    5: subject('美術', '美術'),
  },
  3: {
    1: subject('體育', '體育'),
    2: subject('英語文', '英文'),
    3: subject('體育', '體育'),
    4: subject('化學', '化學'),
    5: subject('彈性學習', '彈性'),
  },
  4: {
    1: subject('國語文', '國文'),
    2: subject('英語文', '英文'),
    3: subject('新媒體藝術', '新媒體'),
    4: subject('英語文', '英文'),
    5: subject('彈性學習', '彈性'),
  },
  5: {
    1: subject('數學', '數學'),
    2: subject('國語文', '國文'),
    3: subject('國語文', '國文'),
    4: subject('音樂', '音樂'),
    5: subject('綜合活動', '綜合'),
  },
  6: {
    1: subject('數學', '數學'),
    2: subject('數學', '數學'),
    3: subject('國語文', '國文'),
    4: subject('地理', '地理'),
    5: subject('資料科學', '資科'),
  },
  7: {
    1: subject('基本設計', '設計'),
    2: subject('數學', '數學'),
    3: subject('班會', '班會'),
    4: subject('地理', '地理'),
    5: subject('資料科學', '資科'),
  },
};

export function isAlternatingSlot(day: SchoolDay, period: Period): boolean {
  return day === 4 && period === 2;
}

/** Thursday period 2 alternates: even weeks are physics, odd weeks are chemistry. */
export function resolveAlternatingSubject(week: number): SubjectInfo {
  return week % 2 === 0
    ? subject('物理（雙週）', '物理', true)
    : subject('化學（單週）', '化學', true);
}

/** Resolves legacy raw subject labels (e.g. from AI prompts) for a given week number. */
export function resolveSubjectLabel(rawSubject: string, week: number): string {
  if (rawSubject === '物理(雙)/化學(單)' || rawSubject === '物理(雙)<br>)/化學(單') {
    return week % 2 === 0 ? '物理' : '化學';
  }
  return rawSubject;
}

export function subjectFor(week: number, day: SchoolDay, period: Period): SubjectInfo {
  if (period === OTHER_PERIOD) return OTHER_SUBJECT;
  const cell = TIMETABLE[period][day];
  if (cell === ALTERNATING) return resolveAlternatingSubject(week);
  return cell;
}

export function isPeriod(value: number): value is Period {
  return (ALL_PERIODS as readonly number[]).includes(value);
}

export function isSchoolDayNumber(value: number): value is SchoolDay {
  return value >= 1 && value <= 5 && Number.isInteger(value);
}

export const HOLIDAYS: Readonly<Record<string, string>> = {
  '2026-09-25': '中秋節',
  '2026-09-28': '教師節',
  '2026-10-09': '國慶補假',
  '2026-10-26': '光復紀念補假',
  '2026-12-25': '行憲紀念日',
  '2027-01-01': '元旦',
};

export interface ExamPeriod {
  readonly start: string;
  readonly end: string;
  readonly name: string;
}

export const EXAMS: readonly ExamPeriod[] = [
  { start: '2026-10-13', end: '2026-10-14', name: '第 1 次定期考' },
  { start: '2026-12-01', end: '2026-12-02', name: '第 2 次定期考' },
  { start: '2027-01-18', end: '2027-01-20', name: '第 3 次定期考' },
] as const;

export function examOn(dateKey: string): ExamPeriod | null {
  return EXAMS.find((exam) => dateKey >= exam.start && dateKey <= exam.end) ?? null;
}

function utcDayNumber(dateKey: string): number {
  const parts = dateKey.split('-');
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

export interface ExamCountdown {
  readonly exam: ExamPeriod;
  readonly days: number;
}

/** Days until the next exam start date on or after `dateKey`, or null after all exams. */
export function nextExamCountdown(dateKey: string): ExamCountdown | null {
  let next: ExamPeriod | null = null;
  for (const exam of EXAMS) {
    if (exam.start >= dateKey && (!next || exam.start < next.start)) {
      next = exam;
    }
  }
  if (!next) return null;
  const days = utcDayNumber(next.start) - utcDayNumber(dateKey);
  return { exam: next, days };
}

export const TODO_CATEGORIES = ['exam', 'homework', 'bring', 'other'] as const;
export type TodoCategory = (typeof TODO_CATEGORIES)[number];

export const CATEGORY_LABELS: Readonly<Record<TodoCategory, string>> = {
  exam: '考試',
  homework: '作業',
  bring: '帶東西',
  other: '事項',
};

export const CATEGORY_MARKS: Readonly<Record<TodoCategory, string>> = {
  exam: '考',
  homework: '作業',
  bring: '帶',
  other: '事',
};

export const CATEGORY_RANK: Readonly<Record<TodoCategory, number>> = {
  exam: 0,
  homework: 1,
  bring: 2,
  other: 3,
};

export const CATEGORY_POINTS: Readonly<Record<TodoCategory, number>> = {
  exam: 3,
  homework: 2,
  bring: 2,
  other: 1,
};

const STORED_PREFIX: Readonly<Record<TodoCategory, string>> = {
  exam: '[考試] ',
  homework: '[作業] ',
  bring: '[帶東西] ',
  other: '[事項] ',
};

export function pointsForCategory(category: string | undefined): number {
  if (category === 'exam') return CATEGORY_POINTS.exam;
  if (category === 'homework') return CATEGORY_POINTS.homework;
  if (category === 'bring') return CATEGORY_POINTS.bring;
  return CATEGORY_POINTS.other;
}

const PREFIX_EXAM_RE = new RegExp('^(\\[考試\\]|【考試】|\\[考\\]|【考】)', 'i');
const PREFIX_HOMEWORK_RE = new RegExp('^(\\[作業\\]|【作業】|\\[作\\]|【作】)', 'i');
const PREFIX_BRING_RE = new RegExp('^(\\[帶東西\\]|【帶東西】|\\[帶\\]|【帶】)', 'i');
const PREFIX_OTHER_RE = new RegExp('^(\\[事項\\]|【事項】|\\[待辦\\]|【待辦】|\\[事\\]|【事】)', 'i');

const KEYWORD_EXAM_ZH_RE = new RegExp('考|測驗|小考|段考|模考|聽寫|默寫');
const KEYWORD_HOMEWORK_ZH_RE = new RegExp('作業|報告|功課|習作|學習單|練習|卷|講義');
const KEYWORD_BRING_ZH_RE = new RegExp('帶|準備|器材|用具|課本|球拍|泳衣');

const STRIP_EXAM_RE = new RegExp('^(\\[考\\]|【考】|\\[考試\\]|【考試】|考試[:：\\s]+)', 'i');
const STRIP_HOMEWORK_RE = new RegExp('^(\\[作\\]|【作】|\\[作業\\]|【作業】|作業[:：\\s]+)', 'i');
const STRIP_BRING_RE = new RegExp('^(\\[帶\\]|【帶】|\\[帶東西\\]|【帶東西】|帶東西[:：\\s]+|帶[:：\\s]+)', 'i');
const STRIP_OTHER_RE = new RegExp('^(\\[事\\]|【事】|\\[事項\\]|【事項】|事項[:：\\s]+|\\[待辦\\]|【待辦】|待辦[:：\\s]+)', 'i');

export function categorizeTaskText(text: string, explicitCategory?: string | null): TodoCategory {
  if (
    explicitCategory === 'exam' ||
    explicitCategory === 'homework' ||
    explicitCategory === 'bring' ||
    explicitCategory === 'other'
  ) {
    return explicitCategory;
  }

  const trimmed = text.trim();
  if (PREFIX_EXAM_RE.test(trimmed)) return 'exam';
  if (PREFIX_HOMEWORK_RE.test(trimmed)) return 'homework';
  if (PREFIX_BRING_RE.test(trimmed)) return 'bring';
  if (PREFIX_OTHER_RE.test(trimmed)) return 'other';

  const lower = trimmed.toLowerCase();
  if (KEYWORD_EXAM_ZH_RE.test(trimmed) || /\b(?:test|exam|quiz)\b/.test(lower)) {
    return 'exam';
  }
  if (KEYWORD_HOMEWORK_ZH_RE.test(trimmed) || /\b(?:hw|homework|report|assignment)\b/.test(lower)) {
    return 'homework';
  }
  if (KEYWORD_BRING_ZH_RE.test(trimmed) || /\b(?:bring|prepare|take)\b/.test(lower)) {
    return 'bring';
  }
  return 'other';
}

export function cleanTaskText(text: string): string {
  const cleaned = text
    .trim()
    .replace(STRIP_EXAM_RE, '')
    .replace(STRIP_HOMEWORK_RE, '')
    .replace(STRIP_BRING_RE, '')
    .replace(STRIP_OTHER_RE, '')
    .trim();
  return cleaned || text.trim();
}

export function formatStoredTaskText(text: string, category: TodoCategory): string {
  return `${STORED_PREFIX[category]}${cleanTaskText(text)}`;
}

export const ALLOWED_ATTACHMENT_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/gif',
  'application/pdf',
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/aac',
  'audio/x-m4a',
] as const;
