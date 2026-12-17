'use client';

import { useEffect, useState } from 'react';
import { DayView } from '../../components/DayView';
import { Icon } from '../../components/Icon';
import { StatusLine } from '../../components/Overlays';
import { PageHead } from '../../components/PageHead';
import { WeekSkeleton } from '../../components/Skeleton';
import { WeekGrid } from '../../components/WeekGrid';
import { KEYS, readLocal, writeLocal } from '../../lib/api';
import { clampWeek, homeWeek, nextSchoolDay, schoolDayOf, weekOf, weekRangeLabel } from '../../lib/dates';
import { TOTAL_WEEKS, type Day } from '../../lib/school';
import { useApp } from '../../lib/store';
import { useNow } from '../../lib/useNow';

type View = 'week' | 'day';

export default function TimetablePage() {
  const app = useApp();
  const now = useNow();
  const [week, setWeek] = useState<number | null>(null);
  const [day, setDay] = useState<Day>(1);
  const [view, setView] = useState<View>('week');

  useEffect(() => {
    if (!now || week !== null) return;
    const next = nextSchoolDay(now);
    setWeek(clampWeek(homeWeek(now)));
    setDay(schoolDayOf(next) ?? 1);
    if (readLocal(KEYS.timetableView) === 'day') setView('day');
  }, [now, week]);

  const chooseView = (v: View) => { setView(v); writeLocal(KEYS.timetableView, v); };
  const current = now ? clampWeek(homeWeek(now)) : null;
  const ready = now && week !== null && !(app.itemsState === 'loading' && Object.keys(app.items).length === 0);

  return (
    <main>
      <PageHead
        title="課表"
        sub={week !== null ? `第 ${week} 週・${weekRangeLabel(week)}` : ' '}
        actions={
          <button type="button" className="icon-button glass" aria-label="新增事項" onClick={() => week !== null && app.openSheet({ kind: 'pick', week })}>
            <Icon name="plus" />
          </button>
        }
      />
      <div className="page-body">
        <StatusLine />
        <div className="week-nav">
          <button type="button" className="icon-button glass" aria-label="上一週" disabled={week === null || week <= 1} onClick={() => setWeek((w) => clampWeek((w ?? 1) - 1))}>
            <Icon name="chevronLeft" />
          </button>
          <div className="segmented" role="tablist" aria-label="顯示方式">
            <button type="button" role="tab" aria-selected={view === 'week'} onClick={() => chooseView('week')}>整週</button>
            <button type="button" role="tab" aria-selected={view === 'day'} onClick={() => chooseView('day')}>單日</button>
          </div>
          <button type="button" className="icon-button glass" aria-label="下一週" disabled={week === null || week >= TOTAL_WEEKS} onClick={() => setWeek((w) => clampWeek((w ?? 1) + 1))}>
            <Icon name="chevronRight" />
          </button>
        </div>
        {week !== null && current !== null && week !== current && (
          <button type="button" className="link-button back-to-week" onClick={() => { setWeek(current); if (now) setDay(schoolDayOf(nextSchoolDay(now)) ?? 1); }}>
            回到{weekOf(now ?? new Date()) === current ? '本週' : '下週'}
          </button>
        )}

        {!ready || week === null || !now ? <WeekSkeleton /> : view === 'week' ? (
          <WeekGrid week={week} now={now} items={app.items} onOpen={(d, period) => app.openSheet({ kind: 'slot', slot: { week, day: d, period } })} />
        ) : (
          <DayView week={week} day={day} now={now} items={app.items} onDay={setDay} onOpen={(period) => app.openSheet({ kind: 'slot', slot: { week, day, period } })} />
        )}
      </div>
    </main>
  );
}
