'use client';

import { useEffect, useState } from 'react';
import { DayView } from '../../components/DayView';
import { Icon } from '../../components/Icon';
import { StatusLine } from '../../components/Overlays';
import { PageHead } from '../../components/PageHead';
import { WeekSkeleton } from '../../components/Skeleton';
import { SlotBody, slotTitle } from '../../components/SlotSheet';
import { WeekGrid } from '../../components/WeekGrid';
import { KEYS, readLocal, writeLocal } from '../../lib/api';
import { clampWeek, homeWeek, nextSchoolDay, schoolDayOf, weekOf, weekRangeLabel } from '../../lib/dates';
import { OTHER_PERIOD, TOTAL_WEEKS, type Day, type Period } from '../../lib/school';
import { useApp, type Slot } from '../../lib/store';
import { useNow } from '../../lib/useNow';

type View = 'week' | 'day';
type InspectorState = { kind: 'slot'; slot: Slot } | { kind: 'pick'; week: number } | null;

export default function TimetablePage() {
  const app = useApp();
  const now = useNow();
  const [week, setWeek] = useState<number | null>(null);
  const [day, setDay] = useState<Day>(1);
  const [view, setView] = useState<View>('week');
  const [inspector, setInspector] = useState<InspectorState>(null);

  useEffect(() => {
    if (!now || week !== null) return;
    const next = nextSchoolDay(now);
    const initialWeek = clampWeek(homeWeek(now));
    const initialDay = schoolDayOf(next) ?? 1;
    setWeek(initialWeek);
    setDay(initialDay);
    setInspector({ kind: 'slot', slot: { week: initialWeek, day: initialDay, period: 1 } });
    if (readLocal(KEYS.timetableView) === 'day') setView('day');
  }, [now, week]);

  const chooseView = (v: View) => {
    setView(v);
    writeLocal(KEYS.timetableView, v);
  };

  const openSlot = (d: Day, period: Period) => {
    if (week === null) return;
    const slot: Slot = { week, day: d, period };
    const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches;
    if (isDesktop) {
      setInspector({ kind: 'slot', slot });
    } else {
      app.openSheet({ kind: 'slot', slot });
    }
  };

  const openAdd = () => {
    if (week === null) return;
    const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches;
    if (isDesktop) {
      setInspector({ kind: 'pick', week });
    } else {
      app.openSheet({ kind: 'pick', week });
    }
  };

  const current = now ? clampWeek(homeWeek(now)) : null;
  const ready = now && week !== null && !(app.itemsState === 'loading' && Object.keys(app.items).length === 0);
  const activeSlot = inspector?.kind === 'slot' ? inspector.slot : null;
  const pickFallbackSlot: Slot | null =
    week !== null
      ? {
          week,
          day: now && weekOf(nextSchoolDay(now)) === week ? (schoolDayOf(nextSchoolDay(now)) ?? 1) : 1,
          period: OTHER_PERIOD,
        }
      : null;

  const backTargetLabel = weekOf(now ?? new Date()) === current ? '回到本週' : '回到下週';

  return (
    <main>
      <PageHead
        title="課表"
        sub={week !== null ? `第 ${week} 週・${weekRangeLabel(week)}` : ' '}
        actions={
          <button type="button" className="icon-button glass" aria-label="新增事項" onClick={openAdd}>
            <Icon name="plus" />
          </button>
        }
      />
      <div className="page-body">
        <StatusLine />

        <div className="timetable-layout">
          <div className="timetable-main">
            <div className="week-nav">
              <button
                type="button"
                className="icon-button glass"
                aria-label="上一週"
                disabled={week === null || week <= 1}
                onClick={() => setWeek((w) => clampWeek((w ?? 1) - 1))}
              >
                <Icon name="chevronLeft" />
              </button>
              <div className="segmented" role="tablist" aria-label="顯示方式">
                <button type="button" role="tab" aria-selected={view === 'week'} onClick={() => chooseView('week')}>
                  {'整週'}
                </button>
                <button type="button" role="tab" aria-selected={view === 'day'} onClick={() => chooseView('day')}>
                  {'單日'}
                </button>
              </div>
              <button
                type="button"
                className="icon-button glass"
                aria-label="下一週"
                disabled={week === null || week >= TOTAL_WEEKS}
                onClick={() => setWeek((w) => clampWeek((w ?? 1) + 1))}
              >
                <Icon name="chevronRight" />
              </button>
            </div>

            {week !== null && current !== null && week !== current && (
              <button
                type="button"
                className="link-button back-to-week"
                onClick={() => {
                  setWeek(current);
                  if (now) setDay(schoolDayOf(nextSchoolDay(now)) ?? 1);
                }}
              >
                {backTargetLabel}
              </button>
            )}

            {!ready || week === null || !now ? (
              <WeekSkeleton />
            ) : view === 'week' ? (
              <WeekGrid
                week={week}
                now={now}
                items={app.items}
                selected={activeSlot && activeSlot.week === week ? { day: activeSlot.day, period: activeSlot.period } : null}
                onOpen={openSlot}
              />
            ) : (
              <DayView
                week={week}
                day={day}
                now={now}
                items={app.items}
                selectedPeriod={
                  activeSlot && activeSlot.week === week && activeSlot.day === day ? activeSlot.period : null
                }
                onDay={setDay}
                onOpen={(period) => openSlot(day, period)}
              />
            )}
          </div>

          <aside className="inspector-desktop glass" aria-label="節次事項檢視">
            {inspector?.kind === 'pick' && pickFallbackSlot ? (
              <>
                <header className="sheet-head">
                  <h2>{'新增事項'}</h2>
                  <button
                    type="button"
                    className="icon-button small"
                    aria-label="關閉新增"
                    onClick={() => setInspector(null)}
                  >
                    <Icon name="close" />
                  </button>
                </header>
                <div className="inspector-scroll">
                  <SlotBody slot={pickFallbackSlot} picking />
                </div>
              </>
            ) : activeSlot ? (
              <>
                <header className="sheet-head">
                  <h2>{slotTitle(activeSlot)}</h2>
                  <button type="button" className="button small-button" onClick={openAdd}>
                    <Icon name="plus" />
                    <span>{'新增'}</span>
                  </button>
                </header>
                <div className="inspector-scroll">
                  <SlotBody slot={activeSlot} picking={false} />
                </div>
              </>
            ) : (
              <div className="slot-body">
                <p className="sheet-sub">{'點選左側課表的任一節次，即可在這裡檢視或編輯事項。'}</p>
                <button type="button" className="button primary wide" onClick={openAdd}>
                  <Icon name="plus" />
                  <span>{'新增事項'}</span>
                </button>
              </div>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}
