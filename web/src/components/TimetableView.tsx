'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { byImportance, countdownLabel, headline, momentOf, weekHeadline, weekName } from '@shared/scene';
import { DaySheet, dutyNames, type DayRow } from './DaySheet';
import { Icon } from './Icon';
import { isInLine } from '../lib/auth';
import { QrLoginCard } from './QrLoginCard';
import { Scene } from './Scene';
import { BlankArrow, BlankKey, BlankSay, flow, useRemembered } from './Skeleton';
import { SeatSheet } from './SeatSheet';
import { Sheet } from './Sheet';
import { WeekGrid, WeekSkeleton } from './WeekGrid';
import { KEYS, readLocal, writeLocal } from '../lib/api';
import { clampWeek, fullKey, getTaipeiNowParts } from '../lib/dates';
import { categoryOf, type ItemStore } from '../lib/items';
import { ALL_PERIODS, DAYS, TOTAL_WEEKS, examOn, nextExamCountdown, type Day, type ExamPeriod, type Period } from '../lib/school';
import { useApp, useOverlays } from '../lib/store';
import { useDutiesState } from '../lib/useDuties';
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
  const [dutyReload, setDutyReload] = useState(0);
  const sawSkeletonRef = useRef(false);

  const moment = useMemo(() => (now ? momentOf(now) : null), [now]);
  const home = moment ? clampWeek(moment.week) : null;
  const week = chosen ?? home;
  const { duties, loading: dutiesLoading } = useDutiesState(
    app.user?.userId ?? null,
    moment?.dateKey ?? null,
    dutyReload
  );
  const likelyHasDuties = useRemembered(() => readLocal(KEYS.rows + 'duties') === '1', false);

  useEffect(() => {
    if (!dutiesLoading && app.user && moment) {
      writeLocal(KEYS.rows + 'duties', duties.length > 0 ? '1' : '0');
    }
  }, [dutiesLoading, duties.length, app.user, moment]);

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

  const deepLinkHandledRef = useRef(false);

  const openSlot = useCallback(
    (atWeek: number, day: Day, period: Period, focusItem?: string) => {
      setPanel(null);
      app.openSheet({
        kind: 'slot',
        slot: { week: atWeek, day, period },
        ...(focusItem ? { focusItem } : {}),
      });
    },
    [app]
  );

  // Deep link from LINE group schedule cards (`/?w=<week>&d=<day>&p=<period>&item=<token>`):
  // jump straight to the target week, open the slot sheet, and auto-open item detail if present.
  useEffect(() => {
    if (deepLinkHandledRef.current) return;
    if (!app.sessionReady || !app.user || !now || app.itemsState === 'loading') return;
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const wRaw = Number(params.get('w'));
    const dRaw = Number(params.get('d'));
    const pRaw = Number(params.get('p'));
    const hasSlotParams = params.has('w') || params.has('d') || params.has('p');
    if (!hasSlotParams) {
      deepLinkHandledRef.current = true;
      return;
    }
    deepLinkHandledRef.current = true;
    const itemParam = (params.get('item') ?? '').trim();
    if (
      Number.isInteger(wRaw) &&
      wRaw >= 1 &&
      wRaw <= TOTAL_WEEKS &&
      (DAYS as readonly number[]).includes(dRaw) &&
      (ALL_PERIODS as readonly number[]).includes(pRaw)
    ) {
      setChosen(wRaw);
      openSlot(wRaw, dRaw as Day, pRaw as Period, itemParam || undefined);
    }
    params.delete('w');
    params.delete('d');
    params.delete('p');
    params.delete('item');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }, [app.sessionReady, app.user, app.itemsState, now, openSlot]);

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
        <div className="ground is-narrow is-stack">
          <button type="button" className="key is-line is-big" onClick={app.login}>
            {'用 LINE 登入'}
          </button>
          {!isInLine() && (
            <QrLoginCard
              target="admin"
              compact
              onApproved={({ user }) => {
                if (user) app.setUser(user, true);
                else window.location.reload();
              }}
            />
          )}
        </div>
      </main>
    );
  }

  const waiting = app.itemsState === 'loading' && Object.keys(app.items).length === 0;
  const bellText = now && moment && week === home ? countdownLabel(now, moment) : null;
  if (!app.sessionReady || !now || !moment || week === null || home === null || waiting) {
    sawSkeletonRef.current = true;
    const reserveFocus = (week === null || week === home) && (Boolean(bellText) || likelyHasDuties);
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
          {reserveFocus && (
            <div ref={flow} className="today-focus is-blank" aria-hidden="true">
              <i ref={flow} className="skeleton-line" />
            </div>
          )}
          <WeekSkeleton week={week} moment={moment} />
          <BlankKey />
        </div>
      </main>
    );
  }

  const retry = (
    <button
      type="button"
      className="key is-small is-sky"
      onClick={() => {
        setDutyReload((n) => n + 1);
        void app.reloadItems();
      }}
    >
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
        {rows.length > 0 ? `共 ${rows.length} 件` : `${moment.when}值日`}
        <Icon name="chevronRight" />
      </button>
    );
  }

  const today = getTaipeiNowParts(now).dateKey;
  const running = examOn(today);
  const countdown = running ? null : nextExamCountdown(today);
  const exam: ExamPeriod | null = running ?? countdown?.exam ?? null;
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
  const hasDayDetails = rows.length + duties.length > 0;
  const showFocusSkeleton = week === home && !bellText && !compactDuty && dutiesLoading && likelyHasDuties;
  const fromSkeleton = sawSkeletonRef.current;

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
      <div className={`ground${app.online ? '' : ' is-stale'}${fromSkeleton ? ' is-revealed' : ''}`}>
        {showFocusSkeleton ? (
          <div ref={flow} className="today-focus is-blank" aria-hidden="true">
            <i ref={flow} className="skeleton-line" />
          </div>
        ) : week === home && (bellText || compactDuty) ? (
          hasDayDetails ? (
            <button
              type="button"
              className={`today-focus${myDuty ? ' is-me' : ''}`}
              onClick={() => setPanel('day')}
            >
              <span className="today-focus-left">{bellText ?? `${moment.when}輪值`}</span>
              <span className="today-focus-right">
                <span>{compactDuty || `${moment.when} ${rows.length} 件待辦`}</span>
                <Icon name="chevronRight" />
              </span>
            </button>
          ) : (
            <div className="today-focus">
              <span className="today-focus-left">{bellText}</span>
              <span className="today-focus-right">
                <span>{dutiesLoading ? '載入值日中…' : '目前無待辦'}</span>
              </span>
            </div>
          )
        ) : null}
        <WeekGrid
          week={week}
          now={now}
          items={app.items}
          enterDirection={motion.direction}
          motionToken={motion.token}
          onOpen={handleOpenWeekSlot}
          onSwipeWeek={(delta) => goToWeek(week + delta)}
        />
        {exam && (
          <button type="button" className="key is-big is-row" onClick={() => setPanel('exam')}>
            <span>{exam.name}</span>
            <span>{!countdown ? '考試中' : countdown.days === 0 ? '今天' : countdown.days === 1 ? '明天' : `${countdown.days} 天`}</span>
          </button>
        )}
      </div>

      {app.authChecked && app.user && !app.user.seatNumber && !app.isAdmin && app.online && askSeat && !seatSkipped && (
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
