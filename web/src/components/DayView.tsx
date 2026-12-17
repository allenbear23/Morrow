'use client';

import { useRef } from 'react';
import { dateKey, dateOf, fullKey } from '../lib/dates';
import { categoryOf, cleanText, sortByImportance, type ItemStore } from '../lib/items';
import { ALL_PERIODS, DAY_SHORT, DAYS, examOn, HOLIDAYS, OTHER_PERIOD, PERIOD_TIME, subjectFor, type Day, type Period } from '../lib/school';
import { Icon } from './Icon';
import { Chip } from './Mark';

const SWIPE_DISTANCE = 56;

type Props = {
  week: number;
  day: Day;
  now: Date;
  items: ItemStore;
  selectedPeriod?: Period | null;
  onDay: (day: Day) => void;
  onOpen: (period: Period) => void;
};

/** One school day: tabs for Monday to Friday, then each period with its subject and items. */
export function DayView({ week, day, now, items, selectedPeriod, onDay, onOpen }: Props) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const today = dateKey(now);
  const key = dateKey(dateOf(week, day));
  const holiday = HOLIDAYS[key];
  const exam = examOn(key);

  const onTouchEnd = (e: React.TouchEvent) => {
    const s = start.current;
    start.current = null;
    if (!s || !e.changedTouches[0]) return;
    const dx = e.changedTouches[0].clientX - s.x;
    const dy = e.changedTouches[0].clientY - s.y;
    if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 2) return;
    const next = day + (dx < 0 ? 1 : -1);
    if (next >= 1 && next <= 5) onDay(next as Day);
  };

  return (
    <div className="day-view">
      <div className="segmented days" role="tablist" aria-label="星期">
        {DAYS.map((d) => {
          const date = dateOf(week, d);
          return (
            <button
              key={d}
              type="button"
              role="tab"
              aria-selected={d === day}
              onClick={() => onDay(d)}
              className={dateKey(date) === today ? 'is-today' : undefined}
            >
              <span className="days-name">{DAY_SHORT[d]}</span>
              <span className="days-date">{date.getDate()}</span>
            </button>
          );
        })}
      </div>

      {(holiday || exam) && (
        <p className="status-line">
          <Icon name="info" />
          <span>{holiday ? `${holiday}，放假。` : `${exam?.name}。`}</span>
        </p>
      )}

      <ol
        className="periods glass"
        aria-label={`星期${DAY_SHORT[day]}的課`}
        onTouchStart={(e) => {
          if (e.touches[0]) start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        }}
        onTouchEnd={onTouchEnd}
      >
        {ALL_PERIODS.map((period) => {
          const list = sortByImportance(items[fullKey(week, period, day)] ?? []);
          const isOther = period === OTHER_PERIOD;
          const isSelected = selectedPeriod === period;
          return (
            <li key={period}>
              <button
                type="button"
                className={`period${isSelected ? ' is-selected' : ''}`}
                onClick={() => onOpen(period)}
                aria-pressed={isSelected || undefined}
              >
                <span className="period-num">
                  {isOther ? '其他' : period}
                  {!isOther && <span className="period-time">{PERIOD_TIME[period]}</span>}
                </span>
                <span className="period-main">
                  <span className="period-subject">{isOther ? '其他事項' : subjectFor(week, day, period).full}</span>
                  {list.map((it, i) => (
                    <span key={i} className={`period-item${it.done ? ' is-done' : ''}`}>
                      <Chip category={categoryOf(it)} />
                      <span>{cleanText(it.text)}</span>
                    </span>
                  ))}
                </span>
                <Icon name="chevronRight" />
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
