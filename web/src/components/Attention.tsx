'use client';

import { categoryOf, cleanText, type ItemStore } from '../lib/items';
import { dateKey, fullKey, nextSchoolDay, schoolDayOf, weekOf } from '../lib/dates';
import { ALL_PERIODS, DAY_SHORT, OTHER_PERIOD, subjectFor, type Day } from '../lib/school';
import type { Duty } from '../lib/store';
import { Chip } from './Mark';

const MAX_ROWS = 3;
const ORDER = { exam: 0, homework: 1, bring: 2, other: 3 } as const;

type Props = { now: Date; items: ItemStore; duties: Duty[] | null; onOpen: (week: number, day: Day, period: number) => void };

export function Attention({ now, items, duties, onOpen }: Props) {
  const next = nextSchoolDay(now);
  const day = schoolDayOf(next) as Day;
  const week = weekOf(next);
  const rows = ALL_PERIODS.flatMap((period) =>
    (items[fullKey(week, period, day)] ?? [])
      .filter((it) => !it.done)
      .map((it) => ({ period, item: it, category: categoryOf(it) })),
  ).sort((a, b) => ORDER[a.category] - ORDER[b.category] || a.period - b.period);

  const shown = rows.slice(0, MAX_ROWS);
  const isTomorrow = dateKey(next) === dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const when = isTomorrow ? '明天' : `星期${DAY_SHORT[day]}`;

  return (
    <section className="section" aria-labelledby="attention-title">
      <h2 id="attention-title" className="section-title">要注意<span className="section-note">{when}（{next.getMonth() + 1}/{next.getDate()}）</span></h2>
      <ul className="rows glass">
        {shown.length === 0 && <li className="row-empty">{when}沒有登記的考試、作業或要帶的東西。</li>}
        {shown.map(({ period, item, category }, i) => (
          <li key={i}>
            <button type="button" className="row" onClick={() => onOpen(week, day, period)}>
              <Chip category={category} />
              <span className="row-main">
                <span className="row-title">{cleanText(item.text)}</span>
                <span className="row-sub">{period === OTHER_PERIOD ? '其他事項' : `第 ${period} 節・${subjectFor(week, day, period).full}`}</span>
              </span>
            </button>
          </li>
        ))}
        {rows.length > MAX_ROWS && <li className="row-empty">{when}還有 {rows.length - MAX_ROWS} 件，點課表上的格子看。</li>}
        {duties && duties.length > 0 && (
          <li className="row duty">
            <span className="chip cat-other">今天值日</span>
            <span className="row-main">
              {duties.map((d) => (
                <span key={d.id} className="row-title">{d.title}：{dutyNames(d)}</span>
              ))}
            </span>
          </li>
        )}
      </ul>
    </section>
  );
}

function dutyNames(d: Duty) {
  if (d.assignedList?.length) return d.assignedList.map((a) => (a.name ? `${a.seat} 號 ${a.name}` : `${a.seat} 號`)).join('、');
  if (d.pickedSeats?.length) return d.pickedSeats.map((s) => `${s} 號`).join('、');
  return '未排定';
}
