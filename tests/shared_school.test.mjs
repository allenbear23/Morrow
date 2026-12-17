import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAYS,
  EXAMS,
  HOLIDAYS,
  OTHER_PERIOD,
  PERIODS,
  PERIOD_NAME,
  PERIOD_TIME,
  SEMESTER_START,
  TOTAL_WEEKS,
  categorizeTaskText,
  cleanTaskText,
  examOn,
  formatStoredTaskText,
  isAlternatingSlot,
  nextExamCountdown,
  pointsForCategory,
  resolveAlternatingSubject,
  resolveSubjectLabel,
  subjectFor,
} from '../shared/school.ts';

describe('shared/school timetable and calendar rules', () => {
  it('exposes the 115-1 academic calendar bounds', () => {
    assert.deepEqual(SEMESTER_START, { year: 2026, month: 8, day: 31 });
    assert.equal(TOTAL_WEEKS, 21);
  });

  it('covers every weekday period 1-7 and period 9 with non-empty subject metadata', () => {
    for (const day of DAYS) {
      for (const period of PERIODS) {
        const info = subjectFor(1, day, period);
        assert.ok(info.full.length > 0, `day=${day} period=${period} missing full name`);
        assert.ok(info.short.length > 0, `day=${day} period=${period} missing short name`);
        assert.ok(PERIOD_NAME[period].length > 0);
        assert.match(PERIOD_TIME[period], /^\d{2}:\d{2}$/);
      }
      const other = subjectFor(1, day, OTHER_PERIOD);
      assert.equal(other.full, '其他事項');
      assert.equal(other.short, '其他');
      assert.equal(other.isAlternating, false);
    }
  });

  it('resolves bi-weekly Thursday period 2: odd weeks chemistry, even weeks physics', () => {
    assert.equal(isAlternatingSlot(4, 2), true);
    assert.equal(isAlternatingSlot(4, 1), false);
    assert.equal(isAlternatingSlot(1, 2), false);

    for (const oddWeek of [1, 3, 5, 19, 21]) {
      const sub = subjectFor(oddWeek, 4, 2);
      assert.equal(sub.full, '化學（單週）');
      assert.equal(sub.short, '化學');
      assert.equal(sub.isAlternating, true);
      assert.equal(resolveAlternatingSubject(oddWeek).short, '化學');
      assert.equal(resolveSubjectLabel('物理(雙)/化學(單)', oddWeek), '化學');
    }

    for (const evenWeek of [2, 4, 6, 18, 20]) {
      const sub = subjectFor(evenWeek, 4, 2);
      assert.equal(sub.full, '物理（雙週）');
      assert.equal(sub.short, '物理');
      assert.equal(sub.isAlternating, true);
      assert.equal(resolveAlternatingSubject(evenWeek).short, '物理');
      assert.equal(resolveSubjectLabel('物理(雙)/化學(單)', evenWeek), '物理');
    }

    assert.equal(resolveSubjectLabel('數學', 2), '數學');
  });

  it('matches known fixed subjects across all five weekdays', () => {
    assert.equal(subjectFor(1, 1, 1).full, '選修化學－物質與能');
    assert.equal(subjectFor(1, 2, 1).full, '選修物理－力學一');
    assert.equal(subjectFor(1, 3, 4).full, '新媒體藝術');
    assert.equal(subjectFor(1, 4, 6).full, '地理');
    assert.equal(subjectFor(1, 5, 6).full, '資料科學');
  });

  it('contains all six national holidays for the semester', () => {
    assert.equal(HOLIDAYS['2026-09-25'], '中秋節');
    assert.equal(HOLIDAYS['2026-09-28'], '教師節');
    assert.equal(HOLIDAYS['2026-10-09'], '國慶補假');
    assert.equal(HOLIDAYS['2026-10-26'], '光復紀念補假');
    assert.equal(HOLIDAYS['2026-12-25'], '行憲紀念日');
    assert.equal(HOLIDAYS['2027-01-01'], '元旦');
    assert.equal(Object.keys(HOLIDAYS).length, 6);
  });

  it('identifies exam windows and hand-calculated countdown days accurately', () => {
    assert.equal(EXAMS.length, 3);
    assert.equal(examOn('2026-10-12'), null);
    assert.equal(examOn('2026-10-13')?.name, '第 1 次定期考');
    assert.equal(examOn('2026-10-14')?.name, '第 1 次定期考');
    assert.equal(examOn('2026-10-15'), null);
    assert.equal(examOn('2026-12-01')?.name, '第 2 次定期考');
    assert.equal(examOn('2027-01-20')?.name, '第 3 次定期考');

    assert.deepEqual(nextExamCountdown('2026-10-12'), {
      exam: EXAMS[0],
      days: 1,
    });
    assert.deepEqual(nextExamCountdown('2026-10-13'), {
      exam: EXAMS[0],
      days: 0,
    });
    // Oct has 31 days: (31 - 15) = 16 in Oct + 30 in Nov + 1 in Dec = 47 days
    assert.deepEqual(nextExamCountdown('2026-10-15'), {
      exam: EXAMS[1],
      days: 47,
    });
    // Dec has 31 days: (31 - 25) = 6 in Dec + 18 in Jan = 24 days
    assert.deepEqual(nextExamCountdown('2026-12-25'), {
      exam: EXAMS[2],
      days: 24,
    });
    assert.equal(nextExamCountdown('2027-01-21'), null);
  });

  it('categorizes task text, strips prefixes, and awards contribution points consistently', () => {
    assert.equal(categorizeTaskText('[考試] 數學 1-3 小考'), 'exam');
    assert.equal(categorizeTaskText('繳交作文學習單'), 'homework');
    assert.equal(categorizeTaskText('記得帶圓規與課本'), 'bring');
    assert.equal(categorizeTaskText('班會討論園遊會攤位'), 'other');
    assert.equal(categorizeTaskText('一般公告', 'exam'), 'exam');

    assert.equal(cleanTaskText('[考試] 第 3 課單字小考'), '第 3 課單字小考');
    assert.equal(cleanTaskText('作業：繳交學習單'), '繳交學習單');
    assert.equal(formatStoredTaskText('作業：繳交學習單', 'homework'), '[作業] 繳交學習單');

    assert.equal(pointsForCategory('exam'), 3);
    assert.equal(pointsForCategory('homework'), 2);
    assert.equal(pointsForCategory('bring'), 2);
    assert.equal(pointsForCategory('other'), 1);
    assert.equal(pointsForCategory('unknown'), 1);
  });
});
