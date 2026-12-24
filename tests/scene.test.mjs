import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { byImportance, headline, momentOf, weekHeadline, weekName } from '../shared/scene.ts';
import { subjectFor } from '../shared/school.ts';

const at = (text) => new Date(`${text}+08:00`);

describe('the moment the timetable is about', () => {
  it('is today while lessons run, with the lesson being taught', () => {
    const moment = momentOf(at('2026-12-23T10:10:00'));
    assert.deepEqual([moment.mode, moment.dateKey, moment.day, moment.when], ['lessons', '2026-12-23', 3, '今天']);
    assert.deepEqual([moment.current, moment.next], [3, null]);
  });

  it('names the next lesson in a break and before school', () => {
    assert.deepEqual([momentOf(at('2026-12-23T11:00:00')).current, momentOf(at('2026-12-23T11:00:00')).next], [null, 4]);
    assert.equal(momentOf(at('2026-12-23T07:00:00')).next, 1);
  });

  it('moves to tomorrow the minute the last lesson ends', () => {
    assert.equal(momentOf(at('2026-12-23T15:59:00')).current, 7);
    const after = momentOf(at('2026-12-23T16:00:00'));
    assert.deepEqual([after.mode, after.dateKey, after.when], ['after', '2026-12-24', '明天']);
  });

  it('skips a holiday and the weekend and names the weekday', () => {
    // 25 December 2026 is a public holiday, a Friday.
    const eve = momentOf(at('2026-12-24T18:00:00'));
    assert.deepEqual([eve.dateKey, eve.day, eve.when], ['2026-12-28', 1, '星期一']);
    assert.equal(momentOf(at('2026-12-27T12:00:00')).when, '明天');
  });
});

describe('the sentence in the sky', () => {
  const evening = momentOf(at('2026-12-23T18:00:00'));
  const name = (period) => subjectFor(evening.week, evening.day, period).full;

  it('says the lesson during lessons', () => {
    const moment = momentOf(at('2026-12-23T10:30:00'));
    assert.equal(headline(moment, []), `現在上${subjectFor(moment.week, 3, 3).full}`);
  });

  it('puts an exam before everything else', () => {
    const open = [{ period: 1, category: 'bring' }, { period: 3, category: 'exam' }];
    assert.equal(headline(evening, open), `明天考${name(3)}`);
    assert.equal([...open].sort(byImportance)[0].category, 'exam');
  });

  it('counts when there is no single exam to name', () => {
    assert.equal(headline(evening, [{ period: 1, category: 'exam' }, { period: 3, category: 'exam' }]), '明天考 2 科');
    assert.equal(headline(evening, [{ period: 1, category: 'homework' }, { period: 9, category: 'exam' }]), '明天有 2 件事');
    assert.equal(headline(evening, []), '明天沒有事');
  });

  it('says so when the day is an exam day', () => {
    assert.equal(headline(momentOf(at('2027-01-17T18:00:00')), []), '明天段考');
  });
});

describe('the name of a week', () => {
  it('is relative next to this week and numbered beyond it', () => {
    const now = at('2026-12-23T12:00:00');
    assert.deepEqual([16, 17, 18, 20].map((week) => weekName(week, now)), ['上週', '本週', '下週', '第 20 週']);
  });
});

describe('the sentence about another week', () => {
  const now = at('2026-12-23T18:00:00');
  const exam = { day: 2, period: 1, category: 'exam' };

  it('names the one exam, counts several, and closes a past week', () => {
    assert.equal(weekHeadline(18, now, [exam]), `下週二考${subjectFor(18, 2, 1).full}`);
    assert.equal(weekHeadline(19, now, [exam]), `週二考${subjectFor(19, 2, 1).full}`);
    assert.equal(weekHeadline(18, now, [exam, { ...exam, day: 3 }]), '下週考 2 科');
    assert.equal(weekHeadline(18, now, [{ ...exam, category: 'bring' }]), '下週有 1 件事');
    assert.equal(weekHeadline(18, now, []), '下週還沒有事');
    assert.equal(weekHeadline(16, now, [exam]), '上週結束了');
    assert.equal(weekHeadline(17, at('2026-12-24T18:00:00'), [exam]), '本週結束了');
  });

  it('says when the week holds the term exam', () => {
    assert.equal(weekHeadline(21, now, []), '第 21 週段考');
  });
});
