'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { dateKey, dateOf, fullKey, nextSchoolDay, startOfDay } from '../lib/dates';
import { categoryOf, sortByImportance, type ItemStore } from '../lib/items';
import { prefersReducedMotion, resolveWeekEnterTiming, weekEnterKeyframes } from '../lib/motion';
import { DAY_SHORT, DAYS, examOn, HOLIDAYS, OTHER_PERIOD, PERIODS, subjectFor, type Day, type Period } from '../lib/school';
import { swipeWeekDelta } from '../lib/swipe';
import { Mark } from './Mark';

type Props = {
  week: number;
  now: Date;
  items: ItemStore;
  selected?: { day: Day; period: Period } | null;
  enterDirection?: -1 | 0 | 1;
  motionToken?: number;
  onOpen: (day: Day, period: Period) => void;
  onSwipeWeek?: (delta: -1 | 1) => void;
};

const ROWS: readonly Period[] = [...PERIODS, OTHER_PERIOD];

// Layout effect so the enter animation starts before the new week's first paint;
// falls back to useEffect during SSR to avoid React's server warning.
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function WeekGrid({ week, now, items, selected, enterDirection = 0, motionToken = 0, onOpen, onSwipeWeek }: Props) {
  const today = dateKey(now);
  const tomorrow = dateKey(nextSchoolDay(now));
  const todayStart = startOfDay(now).getTime();

  const touchStart = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const suppressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const activeAnimation = useRef<Animation | null>(null);
  const lastToken = useRef(motionToken);

  useIsomorphicLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (motionToken === lastToken.current) return;
    lastToken.current = motionToken;
    if (enterDirection !== 1 && enterDirection !== -1) return;
    if (typeof stage.animate !== 'function') return;

    const reduced = prefersReducedMotion();
    const computed =
      typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(stage)
        : null;
    const timing = resolveWeekEnterTiming((name) => computed?.getPropertyValue(name) ?? '');
    const keyframes = weekEnterKeyframes(enterDirection, reduced);
    const duration = reduced ? timing.reducedDurationMs : timing.durationMs;
    const easing = reduced ? timing.reducedEasing : timing.easing;

    let animation: Animation;
    try {
      animation = stage.animate(keyframes, { duration, easing, fill: 'none' });
    } catch {
      // Older WebKit cannot parse the linear() spring token as a WAAPI easing.
      animation = stage.animate(keyframes, { duration, easing: 'ease-out', fill: 'none' });
    }
    activeAnimation.current = animation;
    stage.classList.add('is-switching');

    const cleanup = () => {
      if (activeAnimation.current !== animation) return;
      activeAnimation.current = null;
      stage.classList.remove('is-switching');
    };
    animation.onfinish = cleanup;
    animation.oncancel = cleanup;

    return () => {
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
      cleanup();
    };
  }, [enterDirection, motionToken]);

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) {
      touchStart.current = null;
      return;
    }
    const touch = e.touches[0];
    touchStart.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
  };

  const onTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0];
    if (touch.identifier !== start.id) return;
    const delta = swipeWeekDelta(touch.clientX - start.x, touch.clientY - start.y);
    if (delta === null) return;
    // A swipe also emits a synthetic click on the cell it started on: swallow it.
    suppressClick.current = true;
    if (suppressTimer.current !== null) clearTimeout(suppressTimer.current);
    suppressTimer.current = setTimeout(() => {
      suppressClick.current = false;
      suppressTimer.current = null;
    }, 500);
    onSwipeWeek?.(delta);
  };

  const onTouchCancel = () => {
    touchStart.current = null;
  };

  const openSlot = (day: Day, period: Period) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      if (suppressTimer.current !== null) {
        clearTimeout(suppressTimer.current);
        suppressTimer.current = null;
      }
      return;
    }
    onOpen(day, period);
  };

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
    <div
      className="week glass"
      style={{ touchAction: 'pan-y pinch-zoom' }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
    >
      <p className="visually-hidden">{'左右滑動可切換上一週或下一週'}</p>
      <div ref={stageRef} className="week-stage">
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
                        onClick={() => openSlot(c.day, period)}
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
    </div>
  );
}

function colClass(c: { isToday: boolean; isTomorrow: boolean; isPast: boolean; holiday: string | null }) {
  return [c.isToday && 'is-today', c.isTomorrow && 'is-tomorrow', c.isPast && 'is-past', c.holiday && 'is-holiday']
    .filter(Boolean)
    .join(' ') || undefined;
}
