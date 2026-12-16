// The class's fixed timetable and the school calendar for the 115 first semester.

export const SEMESTER_START = { year: 2026, month: 8, day: 31 }; // Monday of week 1
export const TOTAL_WEEKS = 21;

export const DAYS = [1, 2, 3, 4, 5] as const;
export type Day = (typeof DAYS)[number];
export const DAY_SHORT: Record<Day, string> = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五' };

export const PERIODS = [1, 2, 3, 4, 5, 6, 7] as const;
export const OTHER_PERIOD = 9;
export const ALL_PERIODS = [...PERIODS, OTHER_PERIOD] as const;
export type Period = (typeof ALL_PERIODS)[number];

export const PERIOD_NAME: Record<Period, string> = {
  1: '第一節', 2: '第二節', 3: '第三節', 4: '第四節',
  5: '第五節', 6: '第六節', 7: '第七節', 9: '其他事項',
};

export const PERIOD_TIME: Record<Period, string> = {
  1: '08:10', 2: '09:10', 3: '10:10', 4: '11:10',
  5: '13:00', 6: '14:00', 7: '15:10', 9: '',
};

// The alternating slot (Thursday period 2): physics in even weeks, chemistry in odd weeks.
const ALTERNATING = 'alternating';

type Subject = { full: string; short: string };

const S = (full: string, short: string): Subject => ({ full, short });

// TIMETABLE[period][day]
const TIMETABLE: Record<number, Record<Day, Subject | typeof ALTERNATING>> = {
  1: { 1: S('選修化學－物質與能', '選化'), 2: S('選修物理－力學一', '選物'), 3: S('音樂', '音樂'), 4: S('物理', '物理'), 5: S('美術', '美術') },
  2: { 1: S('選修化學－物質與能', '選化'), 2: S('選修物理－力學一', '選物'), 3: S('英語文', '英文'), 4: ALTERNATING, 5: S('美術', '美術') },
  3: { 1: S('體育', '體育'), 2: S('英語文', '英文'), 3: S('體育', '體育'), 4: S('化學', '化學'), 5: S('彈性學習', '彈性') },
  4: { 1: S('國語文', '國文'), 2: S('英語文', '英文'), 3: S('新媒體藝術', '新媒體'), 4: S('英語文', '英文'), 5: S('彈性學習', '彈性') },
  5: { 1: S('數學', '數學'), 2: S('國語文', '國文'), 3: S('國語文', '國文'), 4: S('音樂', '音樂'), 5: S('綜合活動', '綜合') },
  6: { 1: S('數學', '數學'), 2: S('數學', '數學'), 3: S('國語文', '國文'), 4: S('地理', '地理'), 5: S('資料科學', '資科') },
  7: { 1: S('基本設計', '基設'), 2: S('數學', '數學'), 3: S('班會', '班會'), 4: S('地理', '地理'), 5: S('資料科學', '資科') },
};

export function subjectFor(week: number, day: Day, period: number): Subject {
  const row = TIMETABLE[period as Exclude<Period, typeof OTHER_PERIOD>];
  if (!row) return S('其他事項', '其他');
  const entry = row[day];
  if (entry === ALTERNATING) return week % 2 === 0 ? S('物理（雙週）', '物理') : S('化學（單週）', '化學');
  return entry;
}

export const HOLIDAYS: Record<string, string> = {
  '2026-09-25': '中秋節',
  '2026-09-28': '教師節',
  '2026-10-09': '國慶補假',
  '2026-10-26': '光復紀念補假',
  '2026-12-25': '行憲紀念日',
  '2027-01-01': '元旦',
};

export const EXAMS = [
  { start: '2026-10-13', end: '2026-10-14', name: '第 1 次定期考' },
  { start: '2026-12-01', end: '2026-12-02', name: '第 2 次定期考' },
  { start: '2027-01-18', end: '2027-01-20', name: '第 3 次定期考' },
];

export function examOn(dateKey: string) {
  return EXAMS.find((e) => dateKey >= e.start && dateKey <= e.end) ?? null;
}
