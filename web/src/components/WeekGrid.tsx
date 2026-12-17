'use client';

import { dateKey, dateOf, fullKey, nextSchoolDay, startOfDay } from '../lib/dates';
import { categoryOf, sortByImportance, type ItemStore } from '../lib/items';
import { DAY_SHORT, DAYS, examOn, HOLIDAYS, OTHER_PERIOD, PERIODS, subjectFor, type Day, type Period } from '../lib/school';
import { Mark } from './Mark';

type Props = {
  week: number;
  now: Date;
  items: ItemStore;
  selected?: { day: Day; period: Period } | null;
  onOpen: (day: Day, period: Period) => void;
};

const ROWS: readonly Period[] = [...PERIODS, OTHER_PERIOD];

export function WeekGrid({ week, now, items, selected, onOpen }: Props) {
  const today = dateKey(now);
  const tomorrow = dateKey(nextSchoolDay(now));
  const todayStart = startOfDay(now).getTime();

  const columns = DAYS.map((day) => {
    const date = dateOf(week, day);
    const key = dateKey(date);
    return {
      day,
      date,
      key,
      isToday: key === today,
      isTomorrow: key === tomorrow,
      isPast: date.getTime() < todayStart,
      holiday: HOLIDAYS[key] ?? null,
      exam: examOn(key)?.name ?? null,
    };
  });

  return (
    <div className="week glass">
      <table className="week-table">
        <caption className="visually-hidden">{`第 ${week} 週課表`}</caption>
        <thead>
          <tr>
            <th scope="col" className="week-corner">
              <span className="visually-hidden">{'節次'}</span>
            </th>
            {columns.map((c) => (
              <th key={c.day} scope="col" className={colClass(c)}>
                <span className="week-day">{DAY_SHORT[c.day]}</span>
                <span className="week-date">{c.date.getDate()}</span>
                {c.isTomorrow && <span className="week-flag">{'明天'}</span>}
                {!c.isTomorrow && (c.holiday || c.exam) && (
                  <span className="week-flag quiet">{c.holiday ? '放假' : '段考'}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map((period) => (
            <tr key={period} className={period === OTHER_PERIOD ? 'week-other' : undefined}>
              <th scope="row" className="week-period">
                {period === OTHER_PERIOD ? '其他' : period}
              </th>
              {columns.map((c) => {
                const list = items[fullKey(week, period, c.day)] ?? [];
                const open = list.filter((it) => !it.done);
                const top = sortByImportance(open.length > 0 ? open : list)[0];
                const subject = subjectFor(week, c.day, period);
                const isSelected = selected?.day === c.day && selected?.period === period;
                const label = `星期${DAY_SHORT[c.day]}${period === OTHER_PERIOD ? '其他事項' : `第 ${period} 節${subject.full}`}${list.length ? `，${list.length} 件事項` : ''}`;
                return (
                  <td key={c.day} className={colClass(c)}>
                    <button
                      type="button"
                      className={`week-cell${isSelected ? ' is-selected' : ''}`}
                      onClick={() => onOpen(c.day, period)}
                      aria-label={label}
                      aria-pressed={isSelected || undefined}
                    >
                      {period !== OTHER_PERIOD && <span className="week-subject">{c.holiday ? '' : subject.short}</span>}
                      {top && <Mark category={categoryOf(top)} strong={c.isTomorrow && open.length > 0} more={list.length - 1} />}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function colClass(c: { isToday: boolean; isTomorrow: boolean; isPast: boolean; holiday: string | null }) {
  return [c.isToday && 'is-today', c.isTomorrow && 'is-tomorrow', c.isPast && 'is-past', c.holiday && 'is-holiday']
    .filter(Boolean)
    .join(' ') || undefined;
}
