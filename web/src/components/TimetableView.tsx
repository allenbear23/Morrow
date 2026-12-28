'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { byImportance, countdownLabel, headline, momentOf, weekHeadline, weekName } from '@shared/scene';
import { DaySheet, dutyNames, type DayRow } from './DaySheet';
import { Group } from './Group';
import { Icon } from './Icon';
import { Scene } from './Scene';
import { BlankArrow, BlankKey, BlankSay } from './Skeleton';
import { SeatSheet } from './SeatSheet';
import { Sheet } from './Sheet';
import { WeekGrid, WeekSkeleton } from './WeekGrid';
import { clampWeek, fullKey, getTaipeiNowParts } from '../lib/dates';
import { categoryOf, type ItemStore } from '../lib/items';
import { ALL_PERIODS, DAYS, TOTAL_WEEKS, examOn, nextExamCountdown, type Day, type ExamPeriod, type Period } from '../lib/school';
import { useApp, useOverlays } from '../lib/store';
import { useDuties } from '../lib/useDuties';
import { useNow } from '../lib/useNow';

function openRows(items: ItemStore, week: number, day: Day): DayRow[] {
  return ALL_PERIODS.flatMap((period) =>
    (items[fullKey(week, period, day)] ?? [])
      .filter((item) => !item.done)
      .map((item) => ({ period, item, category: categoryOf(item) }))
  ).sort(byImportance);
}

/** Skipping the seat card lasts until the app is opened again. */
let seatSkipped = false;

function fullDate(key: string): string {
  return key.replaceAll('-', '.');
}

export function TimetableView() {
  const app = useApp();
  const now = useNow();
  const [chosen, setChosen] = useState<number | null>(null);
  const [motion, setMotion] = useState<{ direction: -1 | 0 | 1; token: number }>({ direction: 0, token: 0 });
  const [panel, setPanel] = useState<'day' | 'exam' | null>(null);
  const [askSeat, setAskSeat] = useState(true);

  const moment = useMemo(() => (now ? momentOf(now) : null), [now]);
  const home = moment ? clampWeek(moment.week) : null;
  const week = chosen ?? home;
  const duties = useDuties(app.user?.userId ?? null, moment?.dateKey ?? null);

  // The week stays where the reader left it; only a week that was never chosen follows the clock.
  useEffect(() => {
    if (chosen !== null && chosen === home) setChosen(null);
  }, [chosen, home]);

  const goToWeek = useCallback(
    (target: number) => {
      if (week === null) return;
      const next = clampWeek(target);
      if (next === week) return;
      setChosen(next);
      setMotion(({ token }) => ({ direction: next > week ? 1 : -1, token: token + 1 }));
    },
    [week]
  );

  const openSlot = useCallback(
    (atWeek: number, day: Day, period: Period) => {
      setPanel(null);
      app.openSheet({ kind: 'slot', slot: { week: atWeek, day, period } });
    },
    [app]
  );

  const handleOpenWeekSlot = useCallback(
    (day: Day, period: Period) => {
      if (week !== null) openSlot(week, day, period);
    },
    [week, openSlot]
  );

  const rows = useMemo(
    () => (home !== null && moment ? openRows(app.items, home, moment.day) : []),
    [app.items, home, moment]
  );

  const otherWeekSay = useMemo(() => {
    if (!now || week === null || home === null || week === home) return '';
    return weekHeadline(
      week,
      now,
      DAYS.flatMap((day) => openRows(app.items, week, day).map((row) => ({ ...row, day })))
    );
  }, [app.items, week, home, now]);

  if (app.sessionReady && !app.user) {
    return (
      <main className="page">
        <Scene title="Morrow" say="嗨，我是 Mo" />
        <div className="ground is-narrow">
          <button type="button" className="key is-line is-big" onClick={app.login}>
            {'用 LINE 登入'}
          </button>
        </div>
      </main>
    );
  }

  const waiting = app.itemsState === 'loading' && Object.keys(app.items).length === 0;
  if (!app.sessionReady || !now || !moment || week === null || home === null || waiting) {
    return (
      <main className="page" aria-busy="true">
        <Scene
          title={now && week !== null ? weekName(week, now) : '課表'}
          say={<BlankSay />}
          below={<BlankKey small />}
          sky={moment?.mode}
          day={moment?.day ?? null}
          left={(week === null || week > 1) && <BlankArrow name="chevronLeft" />}
          right={(week === null || week < TOTAL_WEEKS) && <BlankArrow name="chevronRight" />}
        />
        <div className="ground">
          <WeekSkeleton week={week} moment={moment} />
          <BlankKey />
        </div>
      </main>
    );
  }

  const retry = (
    <button type="button" className="key is-small is-sky" onClick={() => void app.reloadItems()}>
      <Icon name="refresh" />
      {'再試一次'}
    </button>
  );

  let say = headline(moment, rows);
  let below = null;
  if (!app.online) {
    say = '沒有網路';
    below = retry;
  } else if (app.itemsState === 'error') {
    say = '讀不到課表';
    below = retry;
  } else if (week !== home) {
    say = otherWeekSay;
    below = (
      <button type="button" className="key is-small is-sky" onClick={() => goToWeek(home)}>
        {`回到${weekName(home, now)}`}
      </button>
    );
  } else if (rows.length + duties.length > 0) {
    below = (
      <button type="button" className="key is-small is-sky" onClick={() => setPanel('day')}>
        {rows.length > 0 ? `共 ${rows.length} 件` : duties[0].title}
        <Icon name="chevronRight" />
      </button>
    );
  }

  const today = getTaipeiNowParts(now).dateKey;
  const running = examOn(today);
  const countdown = running ? null : nextExamCountdown(today);
  const exam: ExamPeriod | null = running ?? countdown?.exam ?? null;
  const bellText = week === home ? countdownLabel(now, moment) : null;
  const myDuty =
    week === home && app.user?.seatNumber
      ? duties.find((d) => d.assignedList.some((a) => a.seatNumber === app.user?.seatNumber)) ?? null
      : null;
  const compactDuty =
    myDuty
      ? `你${moment.when}輪值：${myDuty.title}`
      : duties.length > 0
        ? `${duties[0]!.title}：${dutyNames(duties[0]!)}${duties.length > 1 ? ` 等 ${duties.length} 項` : ''}`
        : '';

  return (
    <main className="page">
      <Scene
        title={weekName(week, now)}
        say={say}
        below={below}
        sky={moment.mode}
        day={week === home ? moment.day : undefined}
        left={
          week > 1 && (
            <button type="button" className="key is-square is-sky" aria-label="上一週" onClick={() => goToWeek(week - 1)}>
              <Icon name="chevronLeft" />
            </button>
          )
        }
        right={
          week < TOTAL_WEEKS && (
            <button type="button" className="key is-square is-sky" aria-label="下一週" onClick={() => goToWeek(week + 1)}>
              <Icon name="chevronRight" />
            </button>
          )
        }
      />
      <div className={app.online ? 'ground' : 'ground is-stale'}>
        {week === home && (bellText || compactDuty) && (
          <button
            type="button"
            className={`today-focus${myDuty ? ' is-me' : ''}`}
            onClick={() => setPanel('day')}
          >
            <span className="today-focus-left">{bellText ?? `${moment.when}輪值`}</span>
            <span className="today-focus-right">
              <span>{compactDuty || (rows.length > 0 ? `今日 ${rows.length} 件待辦` : '查看今日詳情')}</span>
              <Icon name="chevronRight" />
            </span>
          </button>
        )}
        <WeekGrid
          week={week}
          now={now}
          items={app.items}
          enterDirection={motion.direction}
          motionToken={motion.token}
          onOpen={handleOpenWeekSlot}
          onSwipeWeek={(delta) => goToWeek(week + delta)}
        />
        {week === home && duties.length > 0 && (
          <div className="duty-home">
            <Group title={`${moment.when}輪值`}>
              <ul className="list">
                {duties.map((duty) => {
                  const isMe = Boolean(
                    app.user?.seatNumber &&
                      duty.assignedList.some((a) => a.seatNumber === app.user?.seatNumber)
                  );
                  return (
                    <li key={duty.reminderId} className={isMe ? 'is-me' : undefined}>
                      <span className="list-main">{duty.title}</span>
                      {isMe && <span className="tag">{'我'}</span>}
                      <strong className="duty-people">{dutyNames(duty)}</strong>
                    </li>
                  );
                })}
              </ul>
            </Group>
          </div>
        )}
        {exam && (
          <button type="button" className="key is-big is-row" onClick={() => setPanel('exam')}>
            <span>{exam.name}</span>
            <span>{!countdown ? '考試中' : countdown.days === 0 ? '今天' : countdown.days === 1 ? '明天' : `${countdown.days} 天`}</span>
          </button>
        )}
      </div>

      {app.user && !app.user.seatNumber && !app.isAdmin && app.online && askSeat && !seatSkipped && (
        <SeatPrompt
          user={app.user}
          onClose={() => {
            seatSkipped = true;
            setAskSeat(false);
          }}
        />
      )}
      {panel === 'day' && (
        <DaySheet
          title={moment.when}
          week={home}
          day={moment.day}
          rows={rows}
          duties={duties}
          onOpen={(period) => openSlot(home, moment.day, period)}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === 'exam' && exam && (
        <Sheet title={exam.name} onClose={() => setPanel(null)}>
          <ul className="list">
            <li>
              <span className="list-main">{'開始'}</span>
              <strong>{fullDate(exam.start)}</strong>
            </li>
            <li>
              <span className="list-main">{'結束'}</span>
              <strong>{fullDate(exam.end)}</strong>
            </li>
          </ul>
        </Sheet>
      )}
    </main>
  );
}

function SeatPrompt({ user, onClose }: { user: NonNullable<ReturnType<typeof useApp>['user']>; onClose: () => void }) {
  const { sheet } = useOverlays();
  if (sheet) return null;
  return <SeatSheet user={user} onClose={onClose} />;
}
