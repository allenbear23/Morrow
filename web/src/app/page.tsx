'use client';

import { Attention } from '../components/Attention';
import { Icon } from '../components/Icon';
import { StatusLine } from '../components/Overlays';
import { PageHead } from '../components/PageHead';
import { ListSkeleton, WeekSkeleton } from '../components/Skeleton';
import { WeekGrid } from '../components/WeekGrid';
import { homeWeek, weekRangeLabel } from '../lib/dates';
import { useApp } from '../lib/store';
import { useNow } from '../lib/useNow';

export default function HomePage() {
  const app = useApp();
  const now = useNow();
  const week = now ? homeWeek(now) : null;
  const waiting = !now || (app.itemsState === 'loading' && Object.keys(app.items).length === 0);

  return (
    <main>
      <PageHead
        title="今天"
        sub={week ? `第 ${week} 週・${weekRangeLabel(week)}` : ' '}
        actions={
          <button type="button" className="icon-button glass" aria-label="新增事項" onClick={() => week && app.openSheet({ kind: 'pick', week })}>
            <Icon name="plus" />
          </button>
        }
      />
      <div className="page-body">
        <StatusLine />
        {waiting || !week || !now ? (
          <>
            <WeekSkeleton />
            <ListSkeleton rows={3} />
          </>
        ) : (
          <>
            <WeekGrid week={week} now={now} items={app.items} onOpen={(day, period) => app.openSheet({ kind: 'slot', slot: { week, day, period } })} />
            <Attention now={now} items={app.items} duties={app.duties} onOpen={(w, day, period) => app.openSheet({ kind: 'slot', slot: { week: w, day, period } })} />
          </>
        )}
      </div>
    </main>
  );
}
