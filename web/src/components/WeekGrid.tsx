'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { memo } from 'react';
import { dateKey, dateOf, fullKey } from '../lib/dates';
import { KEYS, readLocal } from '../lib/api';
import { flow, useRemembered } from './Skeleton';
import { momentOf, type Moment } from '@shared/scene';
import { CATEGORY_LABEL, categoryOf, cleanText, parseStore, sortByImportance, type ItemStore } from '../lib/items';
import { prefersReducedMotion } from '../lib/motion';
import { swipeWeekDelta } from '../lib/swipe';
import {
  DAY_SHORT,
  DAYS,
  examOn,
  HOLIDAYS,
  OTHER_PERIOD,
  PERIODS,
  subjectFor,
  TOTAL_WEEKS,
  type Day,
  type Period,
} from '../lib/school';
import {
  addVelocitySample,
  clampOffset,
  commitTargetOffset,
  decideRelease,
  isNearCommitTarget,
  pointerVelocity,
  recenterResidualOffset,
  resistOffset,
  resolveEnterStart,
  resolveGestureIntent,
  stepSpring,
  weekSpringConfig,
  WEEK_JUMP_EASING,
  WEEK_JUMP_MS,
  WEEK_SPRING_MAX_DT_S,
  WEEK_SPRING_REST_DISTANCE_PX,
  WEEK_SPRING_REST_VELOCITY_PX_S,
  type PointerSample,
  type SpringConfig,
} from '../lib/weekPager';

type Props = {
  week: number;
  now: Date;
  items: ItemStore;
  enterDirection?: -1 | 0 | 1;
  motionToken?: number;
  onOpen: (day: Day, period: Period) => void;
  onSwipeWeek?: (delta: -1 | 1) => void;
};

const ROWS: readonly Period[] = [...PERIODS, OTHER_PERIOD];
const SNAP_SPRING: SpringConfig = weekSpringConfig();

// Layout effect so the new week is in place before the first paint of a
// transition; falls back to useEffect during SSR to avoid React's warning.
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  startOffset: number;
  grabVelocity: number;
  startWeek: number;
  hasPrev: boolean;
  hasNext: boolean;
  intent: 'pending' | 'horizontal' | 'vertical';
  samples: PointerSample[];
  captured: boolean;
};

type PendingSwipe = { direction: -1 | 1; week: number };

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

type WeekPageProps = {
  /** Null in the page as built, which does not know today's date. */
  week: number | null;
  moment: Moment | null;
  items: ItemStore;
  active: boolean;
  /** The lessons are not known yet: the same table with a bar where each name will stand. */
  waiting?: boolean;
  onOpen: (day: Day, period: Period) => void;
};

/** How a lesson stands in the day the page is about: taught already, being taught, or still to come. */
function progressClass(moment: Moment | null, period: Period): string {
  if (moment?.mode !== 'lessons' || period === OTHER_PERIOD) return '';
  if (period === moment.current) return ' is-now';
  return period < (moment.current ?? moment.next ?? 1) ? ' is-over' : '';
}

function WeekPage({ week, moment, items, active, waiting = false, onOpen }: WeekPageProps) {
  const columns = DAYS.map((day) => {
    if (week === null) return { day, date: null, isFocus: false, isBlank: false, holiday: null, exam: false };
    const date = dateOf(week, day);
    const key = dateKey(date);
    return {
      day,
      date,
      isFocus: key === moment?.dateKey,
      // A holiday with nothing on it is one quiet block instead of eight empty cells.
      isBlank: !!HOLIDAYS[key] && ROWS.every((period) => !items[fullKey(week, period, day)]?.length),
      holiday: HOLIDAYS[key] ?? null,
      exam: examOn(key) !== null,
    };
  });

  // A holiday block added to a table already on screen makes the browser double every row, so the table starts afresh.
  const blanks = columns.map((c) => Number(c.isBlank)).join('');

  return (
    <div className="week-page" aria-hidden={active ? undefined : true} inert={active ? undefined : true}>
      <div key={blanks}>
        <table className="week-table">
          {week !== null && <caption className="visually-hidden">{`第 ${week} 週課表`}</caption>}
          <thead>
            <tr>
              <th scope="col" className="week-corner">
                <span className="visually-hidden">{'節次'}</span>
              </th>
              {columns.map((c) => (
                <th key={c.day} scope="col" className={c.isFocus ? 'week-day is-focus' : 'week-day'}>
                  <span>{DAY_SHORT[c.day]}</span>
                  <span>{c.date ? c.date.getDate() : '\u00A0'}</span>
                  {c.exam && <span className="week-flag">{'段考'}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((period, row) => (
              <tr key={period}>
                <th scope="row" className="week-period">
                  {period === OTHER_PERIOD ? <span className="visually-hidden">{'其他'}</span> : period}
                </th>
                {columns.map((c) => {
                  if (c.isBlank) {
                    if (row > 0) return null;
                    return (
                      <td key={c.day} rowSpan={ROWS.length} className="week-holiday">
                        <button
                          type="button"
                          onClick={() => onOpen(c.day, OTHER_PERIOD)}
                          aria-label={`星期${DAY_SHORT[c.day]}放假，${c.holiday}`}
                        >
                          {'放假'}
                        </button>
                      </td>
                    );
                  }
                  if (waiting || week === null) {
                    return (
                      <td key={c.day}>
                        <span ref={c.isFocus ? flow : undefined} className={c.isFocus ? 'week-cell key is-blank' : 'week-cell'}>
                          <i ref={flow} className="skeleton-line" />
                        </span>
                      </td>
                    );
                  }
                  const open = sortByImportance((items[fullKey(week, period, c.day)] ?? []).filter((it) => !it.done));
                  const top = open.length > 0 ? categoryOf(open[0]) : null;
                  const subject = subjectFor(week, c.day, period);
                  const name = period === OTHER_PERIOD ? '其他事項' : `第 ${period} 節${subject.full}`;
                  const notes = open.map((it) => `，${CATEGORY_LABEL[categoryOf(it)]}：${cleanText(it.text)}`).join('');
                  const label = `星期${DAY_SHORT[c.day]}${name}${notes}`;
                  const isNow = moment?.mode === 'lessons' && period !== OTHER_PERIOD && period === moment.current;
                  const kind = c.isFocus ? ` key${progressClass(moment, period)}` : '';
                  return (
                    <td key={c.day}>
                      <button
                        type="button"
                        className={`week-cell${kind}${top ? ` cat-${top}` : ''}`}
                        onClick={() => onOpen(c.day, period)}
                        aria-label={label}
                      >
                        {period === OTHER_PERIOD ? '其他' : c.holiday ? '' : subject.short}
                        {top && (!c.isFocus || isNow || open.length > 1) && <span className="week-dot" />}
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

const nothing = () => undefined;

let cachedRawItems: string | null = null;
let cachedParsedItems: ItemStore = {};

function readCachedItems(raw: string | null): ItemStore {
  if (raw === cachedRawItems) return cachedParsedItems;
  cachedRawItems = raw;
  cachedParsedItems = parseStore(raw);
  return cachedParsedItems;
}

/**
 * The table before the lessons are known. The day it is about and the holidays come from the date. What was kept
 * from last time only says whether a holiday has something on it, and so stands as lessons; none of it is shown.
 */
export function WeekSkeleton({ week, moment }: { week: number | null; moment: Moment | null }) {
  const raw = useRemembered(() => readLocal(KEYS.items), null);
  const items = readCachedItems(raw);
  return (
    <div className="week" aria-hidden="true" inert>
      <div className="week-track is-still">
        <WeekPage week={week} moment={moment} items={items} active waiting onOpen={nothing} />
      </div>
    </div>
  );
}

export const WeekGrid = memo(function WeekGrid({ week, now, items, enterDirection = 0, motionToken = 0, onOpen, onSwipeWeek }: Props) {
  const moment = momentOf(now);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const widthRef = useRef(0);
  // Presentation offset in px (0 = centre page at rest). Updated from rAF or
  // pointer handlers, never React state, so gestures never re-render.
  const offsetRef = useRef(0);
  const velocityRef = useRef(0); // px/s, only meaningful while a spring runs
  const rafRef = useRef<number | null>(null);
  const springGenRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const reducedSwipeRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const suppressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTokenRef = useRef(motionToken);
  const prevWeekRef = useRef(week);
  const pendingSwipeRef = useRef<PendingSwipe | null>(null);
  const onSwipeRef = useRef(onSwipeWeek);
  onSwipeRef.current = onSwipeWeek;

  // Writes the compositor-only transform straight to the DOM. The centre slot
  // sits at x = -pageWidth, so adding the presentation offset reveals either
  // neighbour. Clamped to ±pageWidth so the 3-slot track never shows a gap.
  const applyTransform = (offset: number) => {
    const track = trackRef.current;
    const width = widthRef.current;
    if (!track || width <= 0) return;
    const visual = clampOffset(offset, width);
    track.style.transform = `translate3d(${-width + visual}px, 0, 0)`;
  };

  const cancelSpring = () => {
    springGenRef.current += 1;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    viewportRef.current?.classList.remove('is-settling');
  };

  // Spring from the current presentation offset/velocity to `target`.
  // `onCommit` runs once as soon as the spring visually arrives near `target`
  // (or settles), so the header and Mo update without waiting for the slow velocity tail.
  const startSpring = (target: number, initialVelocity: number, onCommit?: () => void) => {
    cancelSpring();
    const width = widthRef.current;
    if (width <= 0) {
      pendingSwipeRef.current = null;
      offsetRef.current = 0;
      velocityRef.current = 0;
      applyTransform(0);
      return;
    }
    const safeTarget = clampOffset(target, width);
    // Hand the release/interrupt velocity to the first simulation frame.
    velocityRef.current = Number.isFinite(initialVelocity) ? initialVelocity : 0;
    const gen = springGenRef.current;
    const viewport = viewportRef.current;
    viewport?.classList.add('is-settling');
    let committed = false;
    let last = nowMs();

    const fireCommit = () => {
      if (committed || !onCommit) return;
      committed = true;
      onCommit();
    };

    const tick = (frameTime: number) => {
      if (gen !== springGenRef.current) return;
      const dt = Math.max(0, Math.min((frameTime - last) / 1000, WEEK_SPRING_MAX_DT_S));
      last = frameTime;
      const next = stepSpring(
        { value: offsetRef.current, velocity: velocityRef.current },
        safeTarget,
        SNAP_SPRING,
        dt
      );
      offsetRef.current = next.value;
      velocityRef.current = next.velocity;
      applyTransform(next.value);
      if (next.done) {
        rafRef.current = null;
        offsetRef.current = safeTarget;
        velocityRef.current = 0;
        applyTransform(safeTarget);
        viewport?.classList.remove('is-settling');
        fireCommit();
        return;
      }
      if (!committed && onCommit && isNearCommitTarget(next.value, safeTarget)) {
        fireCommit();
      }
      if (gen !== springGenRef.current) return;
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const releasePointer = (drag: DragState, pointerId: number) => {
    dragRef.current = null;
    if (pointerIdRef.current === pointerId) pointerIdRef.current = null;
    const viewport = viewportRef.current;
    viewport?.classList.remove('is-dragging');
    if (drag.captured && viewport) {
      try {
        if (viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
      } catch {
        // Capture may already have been released by the browser.
      }
    }
  };

  const armClickSuppression = () => {
    suppressClick.current = true;
    if (suppressTimer.current !== null) clearTimeout(suppressTimer.current);
    suppressTimer.current = setTimeout(() => {
      suppressClick.current = false;
      suppressTimer.current = null;
    }, 500);
  };

  const clearClickSuppression = () => {
    suppressClick.current = false;
    if (suppressTimer.current !== null) {
      clearTimeout(suppressTimer.current);
      suppressTimer.current = null;
    }
  };

  // Measure the viewport once before paint and follow resizes (rotation).
  // Until a positive width exists the pager never animates; the CSS base
  // transform keeps the centre page visible.
  useIsomorphicLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () => {
      const width = viewport.getBoundingClientRect().width;
      const next = Number.isFinite(width) && width > 0 ? width : 0;
      widthRef.current = next;
      if (next > 0) applyTransform(offsetRef.current);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  // Recenter after a committed swipe and play arrow/return enter animations.
  // Layout effect guarantees the recenter happens before paint.
  useIsomorphicLayoutEffect(() => {
    const previousWeek = prevWeekRef.current;
    const previousOffset = offsetRef.current;
    const previousVelocity = velocityRef.current;
    const tokenChanged = motionToken !== lastTokenRef.current;
    const weekChanged = week !== previousWeek;
    prevWeekRef.current = week;
    lastTokenRef.current = motionToken;
    if (!weekChanged && !tokenChanged) return;

    const pending = pendingSwipeRef.current;
    if (pending && weekChanged && week === pending.week && week - previousWeek === pending.direction) {
      // The swipe has reached the adjacent page; the parent has made it
      // the centre slot. Translate any remaining sub-threshold offset into
      // the centred slot before paint so nothing snaps or jumps.
      pendingSwipeRef.current = null;
      const residual = recenterResidualOffset(previousOffset, pending.direction, widthRef.current);
      if (
        Math.abs(residual) <= WEEK_SPRING_REST_DISTANCE_PX &&
        Math.abs(previousVelocity) <= WEEK_SPRING_REST_VELOCITY_PX_S
      ) {
        cancelSpring();
        offsetRef.current = 0;
        velocityRef.current = 0;
        applyTransform(0);
      } else {
        offsetRef.current = residual;
        velocityRef.current = previousVelocity;
        applyTransform(residual);
        startSpring(0, previousVelocity);
      }
      return;
    }
    pendingSwipeRef.current = null;

    if (!tokenChanged || !weekChanged) {
      // External week change without a motion token: snap to the new centre.
      cancelSpring();
      offsetRef.current = 0;
      velocityRef.current = 0;
      applyTransform(0);
      return;
    }

    if ((enterDirection !== 1 && enterDirection !== -1) || prefersReducedMotion()) {
      // Reduced motion: no translation or spring, the new week is simply there.
      cancelSpring();
      offsetRef.current = 0;
      velocityRef.current = 0;
      applyTransform(0);
      return;
    }

    if (widthRef.current <= 0) {
      cancelSpring();
      offsetRef.current = 0;
      velocityRef.current = 0;
      return;
    }

    if (Math.abs(week - previousWeek) !== 1) {
      // Non-adjacent jump: slide only makes sense between neighbouring pages.
      // Show the destination immediately and soften the swap with a fade/rise
      // so no unrelated week flashes past.
      cancelSpring();
      offsetRef.current = 0;
      velocityRef.current = 0;
      applyTransform(0);
      const centerPage = trackRef.current?.querySelector<HTMLElement>('.week-page:not([aria-hidden="true"])');
      if (centerPage && typeof centerPage.animate === 'function') {
        centerPage.animate(
          [
            { opacity: 0.6, transform: 'translateY(4px)' },
            { opacity: 1, transform: 'translateY(0)' },
          ],
          { duration: WEEK_JUMP_MS, easing: WEEK_JUMP_EASING }
        );
      }
      return;
    }

    const start = resolveEnterStart(previousOffset, previousWeek, week, enterDirection, widthRef.current);
    // The window slide is a constant offset, so the presentation velocity
    // carries over unchanged for single-week transitions.
    const carryVelocity = Math.abs(week - previousWeek) === 1 ? previousVelocity : 0;
    offsetRef.current = start;
    velocityRef.current = carryVelocity;
    applyTransform(start);
    startSpring(0, carryVelocity);
  }, [week, motionToken, enterDirection]);

  useEffect(() => {
    return () => {
      springGenRef.current += 1;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (suppressTimer.current !== null) {
        clearTimeout(suppressTimer.current);
        suppressTimer.current = null;
      }
    };
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== null) return;
    if (!e.isPrimary) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // A new gesture starts: the previous swipe's suppressed-click window ends,
    // so a legitimate tap right after a swipe is never swallowed.
    clearClickSuppression();
    if (prefersReducedMotion()) {
      reducedSwipeRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
      return;
    }
    if (widthRef.current <= 0) return;

    // Interrupt any spring from its live presentation value and velocity.
    // A grabbed commit no longer counts: the release decides again.
    pendingSwipeRef.current = null;
    cancelSpring();
    const startOffset = offsetRef.current;
    const grabVelocity = velocityRef.current;
    pointerIdRef.current = e.pointerId;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startOffset,
      grabVelocity,
      startWeek: week,
      hasPrev: week > 1,
      hasNext: week < TOTAL_WEEKS,
      intent: 'pending',
      samples: [{ x: e.clientX, t: nowMs() }],
      captured: false,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    if (drag.intent === 'pending') {
      const intent = resolveGestureIntent(dx, dy);
      if (intent === 'vertical') {
        // Let the browser scroll the page vertically; abandon the swipe.
        drag.intent = 'vertical';
        return;
      }
      if (intent !== 'horizontal') return;
      drag.intent = 'horizontal';
      if (!drag.captured) {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.captured = true;
        } catch {
          drag.captured = false;
        }
      }
      viewportRef.current?.classList.add('is-dragging');
    }

    if (drag.intent !== 'horizontal') return;
    if (e.cancelable) e.preventDefault();

    drag.samples = addVelocitySample(drag.samples, { x: e.clientX, t: nowMs() });
    const raw = drag.startOffset + dx;
    const offset = resistOffset(raw, widthRef.current, drag.hasPrev, drag.hasNext);
    offsetRef.current = offset;
    velocityRef.current = 0;
    applyTransform(offset);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const reduced = reducedSwipeRef.current;
    if (reduced && reduced.pointerId === e.pointerId) {
      reducedSwipeRef.current = null;
      const delta = swipeWeekDelta(e.clientX - reduced.x, e.clientY - reduced.y);
      if (delta !== null && onSwipeRef.current) {
        armClickSuppression();
        onSwipeRef.current(delta);
      }
      return;
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    releasePointer(drag, e.pointerId);

    if (drag.intent !== 'horizontal') {
      // Tap, vertical scroll, or a grab without a drag: keep clicks working.
      if (Math.abs(offsetRef.current) > 0.01) startSpring(0, drag.grabVelocity);
      return;
    }

    armClickSuppression();

    const t = nowMs();
    drag.samples = addVelocitySample(drag.samples, { x: e.clientX, t });
    let velocity = pointerVelocity(drag.samples); // px/ms
    if (drag.samples.length < 2) velocity = drag.grabVelocity / 1000;

    const width = widthRef.current;
    const decision = decideRelease({
      offset: offsetRef.current,
      velocity,
      pageWidth: width,
      hasPrev: drag.hasPrev,
      hasNext: drag.hasNext,
    });
    const direction = onSwipeRef.current ? decision.direction : 0;

    if (direction !== 0) {
      pendingSwipeRef.current = { direction, week: drag.startWeek + direction };
      startSpring(commitTargetOffset(direction, width), velocity * 1000, () => {
        const pending = pendingSwipeRef.current;
        const callback = onSwipeRef.current;
        if (!pending || pending.direction !== direction || !callback) return;
        // Called exactly once, after the spring settles on the adjacent page.
        callback(direction);
      });
      return;
    }

    // Snap back (distance, opposite flick, or semester boundary).
    startSpring(0, velocity * 1000);
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reducedSwipeRef.current?.pointerId === e.pointerId) {
      reducedSwipeRef.current = null;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    releasePointer(drag, e.pointerId);
    if (drag.intent === 'horizontal') armClickSuppression();
    if (drag.intent === 'horizontal' || Math.abs(offsetRef.current) > 0.01) {
      startSpring(0, 0);
    }
  };

  const onLostPointerCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    // Touch pointerdown lands on a cell button and the browser gives that
    // button implicit pointer capture. Moving capture to the viewport fires
    // `lostpointercapture` on the button, and it bubbles here; only the
    // viewport itself losing capture means the gesture is over.
    if (e.target !== e.currentTarget) return;
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    releasePointer(drag, e.pointerId);
    if (drag.intent === 'horizontal') {
      armClickSuppression();
      startSpring(0, 0);
    } else if (Math.abs(offsetRef.current) > 0.01) {
      startSpring(0, drag.grabVelocity);
    }
  };

  const onPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reducedSwipeRef.current?.pointerId === e.pointerId) {
      reducedSwipeRef.current = null;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || drag.captured) return;
    // Mouse pointers that leave before a capture can miss pointerup.
    if (drag.intent === 'horizontal') return;
    releasePointer(drag, e.pointerId);
    if (Math.abs(offsetRef.current) > 0.01) startSpring(0, drag.grabVelocity);
  };

  const openSlot = (day: Day, period: Period) => {
    if (suppressClick.current) {
      // Synthetic click immediately after a real drag: swallow it once.
      clearClickSuppression();
      return;
    }
    onOpen(day, period);
  };

  const prevWeek = week > 1 ? week - 1 : null;
  const nextWeek = week < TOTAL_WEEKS ? week + 1 : null;
  const slots: readonly (number | null)[] = [prevWeek, week, nextWeek];

  return (
    <div
      ref={viewportRef}
      className="week"
      style={{ touchAction: 'pan-y pinch-zoom' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onPointerLeave={onPointerLeave}
    >
      <p className="visually-hidden">{'左右滑動可切換上一週或下一週'}</p>
      <div ref={trackRef} className="week-track">
        {slots.map((pageWeek, index) =>
          pageWeek === null ? (
            <div
              key={index === 0 ? 'empty-prev' : 'empty-next'}
              className="week-page is-empty"
              aria-hidden="true"
              inert
            />
          ) : (
            <WeekPage
              key={pageWeek}
              week={pageWeek}
              moment={moment}
              items={items}
              active={pageWeek === week}
              onOpen={openSlot}
            />
          )
        )}
      </div>
    </div>
  );
}, (prev, next) =>
  prev.week === next.week &&
  prev.now === next.now &&
  prev.items === next.items &&
  prev.enterDirection === next.enterDirection &&
  prev.motionToken === next.motionToken &&
  prev.onOpen === next.onOpen &&
  Boolean(prev.onSwipeWeek) === Boolean(next.onSwipeWeek)
);
